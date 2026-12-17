import { Option, Schema } from "effect";

import { fromSlack } from "./text";

/** A message event as Slack sends it, the fields this app reads. */
export const SlackEventSchema = Schema.Struct({
  bot_id: Schema.optional(Schema.String),
  channel: Schema.String,
  channel_type: Schema.optional(Schema.String),
  subtype: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  ts: Schema.String,
  type: Schema.String,
  user: Schema.optional(Schema.String),
});

export type SlackEvent = typeof SlackEventSchema.Type;

/**
 * One Socket Mode frame. Every frame with an `envelope_id` is acknowledged;
 * `disconnect` asks the client to reconnect; `events_api` carries an event.
 */
const SocketFrame = Schema.Struct({
  envelope_id: Schema.optional(Schema.String),
  payload: Schema.optional(
    Schema.Struct({ event: Schema.optional(Schema.Unknown) })
  ),
  type: Schema.String,
});

const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(SocketFrame)
);
const decodeEvent = Schema.decodeUnknownOption(SlackEventSchema);

/** What one Socket Mode frame asks of the client. */
export interface FrameAction {
  /** The envelope to acknowledge, within 3 seconds of receipt. */
  readonly ack: Option.Option<string>;
  /** Slack is about to close this socket: open a new one. */
  readonly reconnect: boolean;
  /** The event it carries, if it is one this app reads. */
  readonly event: Option.Option<SlackEvent>;
}

/** Reads a raw Socket Mode frame. A frame that is not JSON asks nothing. */
export const readFrame = (raw: string): FrameAction => {
  const frame = decodeFrame(raw);
  if (Option.isNone(frame)) {
    return { ack: Option.none(), event: Option.none(), reconnect: false };
  }
  const { envelope_id: envelopeId, payload, type } = frame.value;
  return {
    ack: Option.fromNullishOr(envelopeId),
    event:
      type === "events_api" && payload?.event !== undefined
        ? decodeEvent(payload.event)
        : Option.none(),
    reconnect: type === "disconnect",
  };
};

/** Who may drive the app, and the ids that mean "the app" in a mention. */
export interface Audience {
  /** The app's member id (`U…`) and bot id (`B…`). */
  readonly appIds: readonly string[];
  /** The one member the app answers. */
  readonly ownerId: string;
}

/** A message the app should answer, read for the agent. */
export interface Request {
  readonly channel: string;
  /** The prompt: the message with Slack's markup undone. */
  readonly text: string;
  /** Where the answer goes: the message's thread, or a new one under it. */
  readonly threadTs: string;
  readonly ts: string;
}

/** Why an event is not answered, for the log. */
export type Skip = "not-addressed" | "not-owner" | "empty";

export type Classified =
  | { readonly kind: "answer"; readonly request: Request }
  | { readonly kind: "skip"; readonly reason: Skip };

/**
 * Decides whether an event is a request to the app: an `app_mention`, or a
 * plain message in the app's DM, from the owner, with text left after the
 * mention is removed. Edits, joins, bots and everyone else are skipped.
 */
export const classify = (event: SlackEvent, audience: Audience): Classified => {
  const mention = event.type === "app_mention";
  const direct =
    event.type === "message" &&
    event.channel_type === "im" &&
    event.subtype === undefined &&
    event.bot_id === undefined;
  if (!(mention || direct)) {
    return { kind: "skip", reason: "not-addressed" };
  }
  if (event.user !== audience.ownerId) {
    return { kind: "skip", reason: "not-owner" };
  }
  const text = fromSlack(event.text ?? "", audience.appIds);
  if (text.length === 0) {
    return { kind: "skip", reason: "empty" };
  }
  return {
    kind: "answer",
    request: {
      channel: event.channel,
      text,
      threadTs: event.thread_ts ?? event.ts,
      ts: event.ts,
    },
  };
};

/** The key one Slack message is known by, whichever path brought it. */
export const messageKey = (request: Pick<Request, "channel" | "ts">) =>
  `${request.channel}:${request.ts}`;

/** How many message keys the dedupe remembers. */
const DEDUPE_CAPACITY = 1000;

/**
 * Remembers the last `capacity` keys. `firstTime` is true once per key: the
 * same message can arrive as an event, as a retried event, and through the
 * mention fallback, and is answered once.
 */
export const makeDedupe = (capacity: number = DEDUPE_CAPACITY) => {
  const seen = new Set<string>();
  return {
    firstTime: (key: string) => {
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      if (seen.size > capacity) {
        const [oldest] = seen;
        if (oldest !== undefined) {
          seen.delete(oldest);
        }
      }
      return true;
    },
  } as const;
};

export type Dedupe = ReturnType<typeof makeDedupe>;
