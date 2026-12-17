import { Duration, Effect, Option, Queue } from "effect";

import { readFrame } from "./events";
import { Inbox } from "./inbox";
import { SlackWeb } from "./slack-web";

/** The pause before a closed or failed socket is opened again. */
const RECONNECT_SECONDS = 5;

/**
 * One Socket Mode connection, until Slack or the network closes it. Every
 * envelope is acknowledged before its event is looked at: Slack resends an
 * event it does not see acknowledged within 3 seconds.
 */
const connection = Effect.fn("slack.socket")(function* () {
  const slack = yield* SlackWeb;
  const inbox = yield* Inbox;
  const url = yield* slack.openSocket;
  // A frame's text, or none once the socket closed.
  const frames = yield* Queue.unbounded<Option.Option<string>>();
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const ws = new WebSocket(url);
      ws.addEventListener("message", (message) => {
        Queue.offerUnsafe(frames, Option.some(String(message.data)));
      });
      ws.addEventListener("close", () => {
        Queue.offerUnsafe(frames, Option.none());
      });
      return ws;
    }),
    (ws) =>
      Effect.sync(() => {
        ws.close();
      })
  );
  yield* Effect.logInfo("Slack socket connecting");
  for (;;) {
    const frame = yield* Queue.take(frames);
    if (Option.isNone(frame)) {
      yield* Effect.logInfo("Slack socket closed");
      return;
    }
    const action = readFrame(frame.value);
    if (Option.isSome(action.ack)) {
      socket.send(JSON.stringify({ envelope_id: action.ack.value }));
    }
    if (Option.isSome(action.event)) {
      yield* inbox.receive(action.event.value);
    }
    if (action.reconnect) {
      yield* Effect.logInfo("Slack asked to reconnect");
      return;
    }
  }
}, Effect.scoped);

/** Socket Mode for good: a closed or failed socket is opened again. */
export const socketMode = Effect.gen(function* () {
  for (;;) {
    yield* connection().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Slack socket failed", cause)
      )
    );
    yield* Effect.sleep(Duration.seconds(RECONNECT_SECONDS));
  }
});
