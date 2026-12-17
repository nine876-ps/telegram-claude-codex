import {
  BotApi,
  RateLimited,
  RUN_WAIT_MAX_SEC,
  Unavailable,
} from "@workspace/api";
import type { Run } from "@workspace/api";
import { SlackConfig } from "@workspace/env/slack";
import { Context, Data, Duration, Effect, Layer, Schedule } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

/**
 * The bot's HTTP API as the Slack app uses it: start a run with the owner's
 * key, follow it to its end, return its answer. The client is derived from
 * the API contract in `@workspace/api`, so a change there is a type error
 * here.
 */

/** How long a run may take before the app stops waiting for it. */
const RUN_MAX_MINUTES = 60;

/** How long a busy bot is retried for, and how often. */
const BUSY_RETRY_SECONDS = 30;
const BUSY_RETRIES = 20;

/** The run ended without an answer. */
export class RunEnded extends Data.TaggedError("RunEnded")<{
  readonly status: Exclude<Run["status"], "running" | "succeeded">;
  readonly error: string | undefined;
}> {
  override get message() {
    return this.error === undefined
      ? `run ${this.status}`
      : `run ${this.status}: ${this.error}`;
  }
}

/** The run is still going after `RUN_MAX_MINUTES`; it was left running. */
export class RunTimedOut extends Data.TaggedError("RunTimedOut")<{
  readonly runId: number;
}> {
  override get message() {
    return `run ${this.runId} still running after ${RUN_MAX_MINUTES} minutes`;
  }
}

/** A finished run's answer, as the API returns it. */
export type Answer = NonNullable<Run["result"]> &
  Pick<Run, "pendingAccountActions">;

const make = Effect.gen(function* () {
  const config = yield* SlackConfig;
  const client = yield* HttpApiClient.make(BotApi, {
    baseUrl: config.apiUrl,
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.bearerToken(config.apiKey)
    ),
  });

  /** Follows a run until it ends, `waitSec` at a time. */
  const follow = Effect.fn("botApi.follow")(function* (runId: number) {
    for (;;) {
      const run = yield* client.runs.get({
        params: { runId: `${runId}` },
        query: { waitSec: RUN_WAIT_MAX_SEC },
      });
      if (run.status === "running") {
        continue;
      }
      if (run.status === "succeeded" && run.result !== undefined) {
        return {
          ...run.result,
          pendingAccountActions: run.pendingAccountActions,
        };
      }
      return yield* new RunEnded({
        error: run.error,
        status: run.status === "succeeded" ? "failed" : run.status,
      });
    }
  });

  /**
   * Runs `prompt` as the key's holder, with full powers and nothing sent to
   * Telegram, and returns its answer. `idempotencyKey` makes a repeat of the
   * same Slack message return the first run. A bot that is busy (all slots
   * taken, or two runs of this key going) is retried for a while.
   */
  const ask = Effect.fn("botApi.ask")(function* (
    prompt: string,
    idempotencyKey: string
  ) {
    const { runId } = yield* client.runs
      .create({
        headers: { "idempotency-key": idempotencyKey },
        payload: { deliver: "never", profile: "full", prompt },
      })
      .pipe(
        Effect.retry({
          schedule: Schedule.spaced(Duration.seconds(BUSY_RETRY_SECONDS)),
          times: BUSY_RETRIES,
          while: (error) =>
            error instanceof RateLimited || error instanceof Unavailable,
        })
      );
    return yield* follow(runId).pipe(
      Effect.timeoutOrElse({
        duration: Duration.minutes(RUN_MAX_MINUTES),
        orElse: () => Effect.fail(new RunTimedOut({ runId })),
      })
    );
  });

  return { ask } as const;
});

/** BotRuns: agent runs through the bot's HTTP API. */
export class BotRuns extends Context.Service<
  BotRuns,
  Effect.Success<typeof make>
>()("@workspace/slack/BotRuns") {
  static readonly layer = Layer.effect(BotRuns, make);
}
