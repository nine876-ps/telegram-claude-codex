import { SlackConfig } from "@workspace/env/slack";
import { Context, Effect, Layer, Option } from "effect";

import { BotRuns } from "./bot-api";
import { classify, makeDedupe, messageKey } from "./events";
import type { Request, SlackEvent } from "./events";
import { failureText, promptFor, replyText } from "./reply";
import { SlackWeb } from "./slack-web";
import { splitMessage, toSlack } from "./text";

/**
 * Where every Slack event lands, from the socket or the mention fallback:
 * classified, deduplicated, then answered in the background so the socket
 * keeps acknowledging while a run works.
 */
const make = Effect.gen(function* () {
  const config = yield* SlackConfig;
  const slack = yield* SlackWeb;
  const runs = yield* BotRuns;

  const me = yield* slack.whoAmI;
  const appIds = [me.userId, ...Option.toArray(me.botId)];
  yield* Effect.logInfo(`Slack app is ${appIds.join(", ")}`);
  const audience = { appIds, ownerId: config.ownerId } as const;
  const dedupe = makeDedupe();

  /** Runs one request and posts its answer, or why it failed, in thread. */
  const answer = Effect.fn("slack.answer")(function* (request: Request) {
    const key = messageKey(request);
    yield* Effect.logInfo(`Slack request ${key}`);
    const reply = yield* runs
      .ask(promptFor(request, config.promptNote), `slack-${key}`)
      .pipe(
        Effect.map(replyText),
        Effect.catch((error) =>
          Effect.logWarning(`Slack request ${key} failed`, error).pipe(
            Effect.as(failureText(error))
          )
        )
      );
    for (const text of splitMessage(toSlack(reply))) {
      yield* slack.post({
        channel: request.channel,
        text,
        threadTs: request.threadTs,
      });
    }
  });

  /** Takes one event; answers it at most once, in a fiber of its own. */
  const receive = Effect.fn("slack.receive")(function* (event: SlackEvent) {
    const verdict = classify(event, audience);
    if (verdict.kind === "skip") {
      yield* Effect.logDebug(
        `Slack ${event.type} in ${event.channel} skipped: ${verdict.reason}`
      );
      return;
    }
    if (!dedupe.firstTime(messageKey(verdict.request))) {
      return;
    }
    yield* answer(verdict.request).pipe(
      Effect.catch((error) =>
        Effect.logError("Slack answer not posted", error)
      ),
      Effect.forkDetach
    );
  });

  return { appIds, receive } as const;
});

/** Inbox: the app's own ids, and the one door every event comes in by. */
export class Inbox extends Context.Service<
  Inbox,
  Effect.Success<typeof make>
>()("@workspace/slack/Inbox") {
  static readonly layer = Layer.effect(Inbox, make);
}
