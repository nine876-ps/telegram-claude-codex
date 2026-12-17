import { BunRuntime } from "@effect/platform-bun";
import { loggerLayer } from "@workspace/core/logger";
import { SlackConfig } from "@workspace/env/slack";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { BotRuns } from "./bot-api";
import { Inbox } from "./inbox";
import { pollMentions } from "./poll";
import { SlackWeb } from "./slack-web";
import { socketMode } from "./socket";

/**
 * The Slack front door: a separate process beside the Telegram bot. Socket
 * Mode brings the owner's mentions and DMs in, the bot's HTTP API runs them,
 * and the answer goes back to the Slack thread. It needs no public URL.
 */

const AppLive = Inbox.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(SlackWeb.layer, BotRuns.layer)),
  Layer.provideMerge(SlackConfig.layer),
  Layer.provide(FetchHttpClient.layer)
);

const main = Effect.gen(function* () {
  const config = yield* SlackConfig;
  yield* Effect.logInfo("Slack app starting");
  yield* config.pollSeconds > 0
    ? Effect.all([socketMode, pollMentions()], { concurrency: "unbounded" })
    : socketMode;
});

BunRuntime.runMain(
  main.pipe(Effect.provide(AppLive), Effect.provide(loggerLayer))
);
