import { SlackConfig } from "@workspace/env/slack";
import { Context, Data, Duration, Effect, Layer, Option, Schema } from "effect";
import type { Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/**
 * The Slack Web API methods this app calls, as an Effect service over
 * `HttpClient`. Every call sends a form body (each method takes one) and
 * fails with `SlackApiError` when Slack answers `ok: false`.
 */

const SLACK_API = "https://slack.com/api";
const REQUEST_SECONDS = 30;

/** Messages one history or replies read returns at most. */
const PAGE_LIMIT = 100;

/** Channels one `users.conversations` read returns at most. */
const CHANNELS_LIMIT = 200;

/** The form fields the methods below send; unset ones are left out. */
interface SlackParams {
  readonly channel?: string;
  readonly exclude_archived?: boolean;
  readonly limit?: number;
  readonly oldest?: string;
  readonly text?: string;
  readonly thread_ts?: string;
  readonly ts?: string;
  readonly types?: string;
  readonly unfurl_links?: boolean;
}

/** Slack answered `ok: false`; `error` is its code, such as `not_in_channel`. */
export class SlackApiError extends Data.TaggedError("SlackApiError")<{
  readonly error: string;
  readonly method: string;
}> {
  override get message() {
    return `${this.method}: ${this.error}`;
  }
}

const Status = Schema.Struct({
  error: Schema.optional(Schema.String),
  ok: Schema.Boolean,
});

const ConnectionsOpen = Schema.Struct({ url: Schema.String });

const AuthTest = Schema.Struct({
  bot_id: Schema.optional(Schema.String),
  user_id: Schema.String,
});

const Conversations = Schema.Struct({
  channels: Schema.Array(Schema.Struct({ id: Schema.String })),
});

/** A channel message as history and replies return it. */
const HistoryMessageSchema = Schema.Struct({
  latest_reply: Schema.optional(Schema.String),
  subtype: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  ts: Schema.String,
  user: Schema.optional(Schema.String),
});

export type HistoryMessage = typeof HistoryMessageSchema.Type;

const Messages = Schema.Struct({
  messages: Schema.optional(Schema.Array(HistoryMessageSchema)),
});

const make = Effect.gen(function* () {
  const config = yield* SlackConfig;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);

  /** One method call: its JSON once Slack said `ok`. */
  const call = (
    method: string,
    params: SlackParams,
    token: Redacted.Redacted = config.botToken
  ) =>
    Effect.gen(function* () {
      const response = yield* client.execute(
        HttpClientRequest.post(`${SLACK_API}/${method}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyUrlParams(params)
        )
      );
      const json = yield* response.json;
      const status = yield* Schema.decodeUnknownEffect(Status)(json);
      if (!status.ok) {
        return yield* new SlackApiError({
          error: status.error ?? "unknown_error",
          method,
        });
      }
      return json;
    }).pipe(
      Effect.timeout(Duration.seconds(REQUEST_SECONDS)),
      Effect.withSpan("slack.call", { attributes: { method } })
    );

  /** A Socket Mode URL, good for one connection (app-level token). */
  const openSocket = call("apps.connections.open", {}, config.appToken).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ConnectionsOpen)),
    Effect.map(({ url }) => url)
  );

  /** The app's own ids: its member id and, when it has one, its bot id. */
  const whoAmI = call("auth.test", {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(AuthTest)),
    Effect.map(({ bot_id: botId, user_id: userId }) => ({
      botId: Option.fromNullishOr(botId),
      userId,
    }))
  );

  /** Posts one message, in a thread when `threadTs` is given. */
  const post = (message: {
    readonly channel: string;
    readonly text: string;
    readonly threadTs: string;
  }) =>
    call("chat.postMessage", {
      channel: message.channel,
      text: message.text,
      thread_ts: message.threadTs,
      unfurl_links: false,
    }).pipe(Effect.asVoid);

  /** The public and private channels the app is a member of (first page). */
  const memberChannels = call("users.conversations", {
    exclude_archived: true,
    limit: CHANNELS_LIMIT,
    types: "public_channel,private_channel",
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Conversations)),
    Effect.map(({ channels }) => channels.map(({ id }) => id))
  );

  /** A channel's top-level messages since `oldest`, newest first. */
  const history = (channel: string, oldest: string) =>
    call("conversations.history", { channel, limit: PAGE_LIMIT, oldest }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Messages)),
      Effect.map(({ messages }) => messages ?? [])
    );

  /** A thread's messages since `oldest`, its parent included. */
  const replies = (channel: string, threadTs: string, oldest: string) =>
    call("conversations.replies", {
      channel,
      limit: PAGE_LIMIT,
      oldest,
      ts: threadTs,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Messages)),
      Effect.map(({ messages }) => messages ?? [])
    );

  return {
    history,
    memberChannels,
    openSocket,
    post,
    replies,
    whoAmI,
  } as const;
});

/** SlackWeb: the Slack Web API calls, authenticated from `SlackConfig`. */
export class SlackWeb extends Context.Service<
  SlackWeb,
  Effect.Success<typeof make>
>()("@workspace/slack/SlackWeb") {
  static readonly layer = Layer.effect(SlackWeb, make);
}
