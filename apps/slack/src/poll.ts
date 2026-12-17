import { SlackConfig } from "@workspace/env/slack";
import { Duration, Effect, Option } from "effect";

import type { Audience, SlackEvent } from "./events";
import { Inbox } from "./inbox";
import { SlackWeb } from "./slack-web";
import type { HistoryMessage } from "./slack-web";
import { mentionsApp } from "./text";

/**
 * The mention fallback. A mention typed in some clients is an app entity
 * (`<@B…>`), not the app's member (`<@U…>`), and Slack sends no
 * `app_mention` for it. So the app also reads the channels it is in and
 * treats an owner's message that mentions it in any form as a mention. A
 * message that also came as an event is answered once (the inbox dedupes).
 */

const MS_PER_SECOND = 1000;

/** How far back a thread may have started and still be followed. */
const THREAD_WINDOW_HOURS = 6;
const THREAD_WINDOW = Duration.hours(THREAD_WINDOW_HOURS);

/** How often the list of channels the app is in is read again. */
const CHANNELS_REFRESH_MINUTES = 5;
const CHANNELS_REFRESH = Duration.minutes(CHANNELS_REFRESH_MINUTES);

/** Each read overlaps the last by this much, so no message falls between. */
const OVERLAP_SECONDS = 2;
const OVERLAP = Duration.seconds(OVERLAP_SECONDS);

/** On the first read, mentions this recent are still answered. */
const FIRST_LOOKBACK_SECONDS = 30;
const FIRST_LOOKBACK = Duration.seconds(FIRST_LOOKBACK_SECONDS);

/** Slack timestamps carry microseconds. */
const TS_DECIMALS = 6;

/** A Slack timestamp (`seconds.micros`) for a moment in milliseconds. */
export const slackTs = (millis: number) =>
  (millis / MS_PER_SECOND).toFixed(TS_DECIMALS);

/**
 * A polled channel message as the `app_mention` event it stands for, when it
 * is a plain message from the owner that mentions the app.
 */
export const polledMention = (
  message: HistoryMessage,
  channel: string,
  audience: Audience
): Option.Option<SlackEvent> =>
  message.user === audience.ownerId &&
  message.subtype === undefined &&
  message.text !== undefined &&
  mentionsApp(message.text, audience.appIds)
    ? Option.some({
        channel,
        text: message.text,
        thread_ts: message.thread_ts,
        ts: message.ts,
        type: "app_mention",
        user: message.user,
      })
    : Option.none();

const after = (ts: string, from: string) => Number(ts) > Number(from);

/** Every message in `channel` newer than `from`, thread replies included. */
const newMessages = Effect.fn("slack.poll.channel")(function* (
  channel: string,
  from: string
) {
  const slack = yield* SlackWeb;
  const recent = yield* slack.history(
    channel,
    slackTs(Date.now() - Duration.toMillis(THREAD_WINDOW))
  );
  const found = recent.filter((message) => after(message.ts, from));
  for (const parent of recent) {
    if (parent.latest_reply !== undefined && after(parent.latest_reply, from)) {
      const replies = yield* slack.replies(channel, parent.ts, from);
      found.push(
        ...replies.filter(
          (reply) => reply.ts !== parent.ts && after(reply.ts, from)
        )
      );
    }
  }
  return found;
});

/** Reads the app's channels every `seconds` for mentions, for good. */
export const pollMentions = Effect.fn("slack.poll")(function* () {
  const config = yield* SlackConfig;
  const slack = yield* SlackWeb;
  const inbox = yield* Inbox;
  const audience = { appIds: inbox.appIds, ownerId: config.ownerId } as const;

  let since = slackTs(Date.now() - Duration.toMillis(FIRST_LOOKBACK));
  let channels: readonly string[] = [];
  let channelsAt = 0;

  const tick = Effect.gen(function* () {
    if (Date.now() - channelsAt > Duration.toMillis(CHANNELS_REFRESH)) {
      channels = yield* slack.memberChannels;
      channelsAt = Date.now();
    }
    const from = since;
    since = slackTs(Date.now() - Duration.toMillis(OVERLAP));
    for (const channel of channels) {
      const messages = yield* newMessages(channel, from).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`Slack poll of ${channel} failed`, error).pipe(
            Effect.as([])
          )
        )
      );
      for (const message of messages) {
        const event = polledMention(message, channel, audience);
        if (Option.isSome(event)) {
          yield* inbox.receive(event.value);
        }
      }
    }
  });

  yield* Effect.logInfo(`Slack mention fallback every ${config.pollSeconds}s`);
  return yield* tick.pipe(
    Effect.catch((error) => Effect.logWarning("Slack poll failed", error)),
    Effect.andThen(Effect.sleep(Duration.seconds(config.pollSeconds))),
    Effect.forever
  );
});
