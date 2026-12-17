import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
} from "effect";

import "./load-root-env";

/** Where the bot's HTTP API listens when `BOT_API_URL` is unset. */
export const BOT_API_URL_DEFAULT = "http://127.0.0.1:8787";

/** How often the mention fallback reads channels when unset, in seconds. */
const POLL_SECONDS_DEFAULT = 15;

/**
 * Parses a Slack token: non-blank and with the prefix Slack gives that kind,
 * `xapp-` for an app-level token, `xoxb-` for a bot token. A token pasted in
 * the other variable fails here instead of at the first Slack call.
 */
export const parseSlackToken = (
  raw: string,
  envName: string,
  prefix: "xapp-" | "xoxb-"
) => {
  const token = raw.trim();
  return token.startsWith(prefix) && token.length > prefix.length
    ? Result.succeed(token)
    : Result.fail(`${envName}: expected a token starting with ${prefix}`);
};

/**
 * Parses `SLACK_USER_ID`: a Slack member id (`U…`, or `W…` on Enterprise
 * Grid), from the member's profile → ⋯ → Copy member ID.
 */
export const parseSlackUserId = (raw: string) => {
  const id = raw.trim();
  return /^[UW][A-Z0-9]{2,}$/u.test(id)
    ? Result.succeed(id)
    : Result.fail(
        `SLACK_USER_ID: expected a member id such as U012ABCDEF, got "${id}"`
      );
};

/**
 * Parses `BOT_API_URL`: an http(s) URL without a trailing slash. Blank => the
 * bot's default loopback port.
 */
export const parseBotApiUrl = (raw: string | undefined) => {
  const url = raw?.trim().replace(/\/+$/u, "") ?? "";
  if (url.length === 0) {
    return Result.succeed(BOT_API_URL_DEFAULT);
  }
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  return parsed !== undefined &&
    (parsed.protocol === "https:" || parsed.protocol === "http:")
    ? Result.succeed(url)
    : Result.fail(`BOT_API_URL: expected an http(s) URL, got "${url}"`);
};

/** A secret that must be there, kept redacted. */
const requiredToken = (envName: string, prefix: "xapp-" | "xoxb-") =>
  Effect.gen(function* () {
    const raw = yield* Config.Redacted(envName);
    const token = parseSlackToken(Redacted.value(raw), envName, prefix);
    return Result.isFailure(token)
      ? yield* Effect.die(token.failure)
      : Redacted.make(token.success);
  });

/**
 * Reads and validates the Slack front door's configuration. Every required
 * value fails the boot when missing or malformed, so a typo surfaces at once
 * rather than as a silent socket.
 */
const load = Effect.gen(function* () {
  // App-level token with `connections:write`: opens the Socket Mode socket.
  const appToken = yield* requiredToken("SLACK_APP_TOKEN", "xapp-");
  // Bot token: posts the answers and reads the channels it is in.
  const botToken = yield* requiredToken("SLACK_BOT_TOKEN", "xoxb-");

  // The one Slack member the app answers. Everybody else is ignored: a run
  // has the owner's powers.
  const ownerId = parseSlackUserId(yield* Config.String("SLACK_USER_ID"));
  if (Result.isFailure(ownerId)) {
    return yield* Effect.die(ownerId.failure);
  }

  // Free text added to every prompt, such as what the workspace is and what
  // may be said there. `{channel}` is replaced with the channel id.
  const promptNote = Option.filter(
    yield* Config.option(Config.String("SLACK_PROMPT_NOTE")),
    (note) => note.trim().length > 0
  );

  const apiUrl = parseBotApiUrl(
    Option.getOrUndefined(yield* Config.option(Config.String("BOT_API_URL")))
  );
  if (Result.isFailure(apiUrl)) {
    return yield* Effect.die(apiUrl.failure);
  }
  // A key from /apikeys: every run acts as the key's holder.
  const apiKey = yield* Config.Redacted("BOT_API_KEY");
  if (Redacted.value(apiKey).trim().length === 0) {
    return yield* Effect.die("BOT_API_KEY must not be empty");
  }

  // Mentions Slack sends no event for are found by reading the channels the
  // app is in this often. 0 turns the fallback off.
  const pollSeconds = yield* Config.Int("SLACK_POLL_SECONDS").pipe(
    Config.withDefault(POLL_SECONDS_DEFAULT)
  );
  if (pollSeconds < 0) {
    return yield* Effect.die(
      `SLACK_POLL_SECONDS must be 0 or more, got ${pollSeconds}`
    );
  }

  return {
    apiKey,
    apiUrl: apiUrl.success,
    appToken,
    botToken,
    ownerId: ownerId.success,
    pollSeconds,
    promptNote,
  } as const;
});

/**
 * SlackConfig service: the Slack app's validated, redacted configuration.
 * Provide `SlackConfig.layer` at the app's composition root.
 */
export class SlackConfig extends Context.Service<
  SlackConfig,
  Effect.Success<typeof load>
>()("@workspace/SlackConfig") {
  static readonly layer = Layer.effect(SlackConfig, load);
}
