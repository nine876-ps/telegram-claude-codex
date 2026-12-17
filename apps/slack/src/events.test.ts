import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { classify, makeDedupe, messageKey, readFrame } from "./events";
import type { SlackEvent } from "./events";
import { polledMention, slackTs } from "./poll";

const AUDIENCE = { appIds: ["U0APP", "B0APP"], ownerId: "U0OWNER" };

const mention: SlackEvent = {
  channel: "C0CHAN",
  text: "<@U0APP> summarize the thread",
  ts: "1700000000.000200",
  type: "app_mention",
  user: "U0OWNER",
};

/** Why `classify` skips an event, or `answered`. */
const skipReason = (event: SlackEvent) => {
  const verdict = classify(event, AUDIENCE);
  return verdict.kind === "skip" ? verdict.reason : "answered";
};

describe("readFrame", () => {
  test("an event envelope is acknowledged and its event read", () => {
    const action = readFrame(
      JSON.stringify({
        envelope_id: "env-1",
        payload: { event: mention, event_id: "Ev1" },
        type: "events_api",
      })
    );
    expect(Option.getOrUndefined(action.ack)).toBe("env-1");
    expect(Option.getOrUndefined(action.event)).toEqual(mention);
    expect(action.reconnect).toBe(false);
  });

  test("disconnect asks to reconnect; junk asks nothing", () => {
    expect(readFrame('{"type":"disconnect"}').reconnect).toBe(true);
    const junk = readFrame("not json");
    expect(Option.isNone(junk.ack)).toBe(true);
    expect(Option.isNone(junk.event)).toBe(true);
  });
});

describe("classify", () => {
  test("the owner's mention is answered in its thread", () => {
    expect(classify(mention, AUDIENCE)).toEqual({
      kind: "answer",
      request: {
        channel: "C0CHAN",
        text: "summarize the thread",
        threadTs: "1700000000.000200",
        ts: "1700000000.000200",
      },
    });
    const reply = { ...mention, thread_ts: "1700000000.000100" };
    const verdict = classify(reply, AUDIENCE);
    expect(verdict.kind === "answer" && verdict.request.threadTs).toBe(
      "1700000000.000100"
    );
  });

  test("a plain DM from the owner is answered", () => {
    const dm = {
      channel: "D0DM",
      channel_type: "im",
      text: "hi",
      ts: "1",
      type: "message",
      user: "U0OWNER",
    };
    expect(classify(dm, AUDIENCE).kind).toBe("answer");
  });

  test("others, edits, bots, channel chatter and bare mentions are not", () => {
    expect(skipReason({ ...mention, user: "U0PEER" })).toBe("not-owner");
    expect(skipReason({ ...mention, text: "<@U0APP>" })).toBe("empty");
    expect(skipReason({ ...mention, type: "message" })).toBe("not-addressed");
    const dm = { ...mention, channel_type: "im", type: "message" };
    expect(skipReason({ ...dm, subtype: "message_changed" })).toBe(
      "not-addressed"
    );
    expect(skipReason({ ...dm, bot_id: "B0APP" })).toBe("not-addressed");
  });
});

describe("makeDedupe", () => {
  test("a key is new once", () => {
    const dedupe = makeDedupe();
    const key = messageKey({ channel: "C0CHAN", ts: "1.2" });
    expect(dedupe.firstTime(key)).toBe(true);
    expect(dedupe.firstTime(key)).toBe(false);
  });

  test("the oldest key is forgotten past the capacity", () => {
    const dedupe = makeDedupe(2);
    dedupe.firstTime("a");
    dedupe.firstTime("b");
    dedupe.firstTime("c");
    expect(dedupe.firstTime("b")).toBe(false);
    expect(dedupe.firstTime("a")).toBe(true);
  });
});

const polled = {
  text: "<@B0OTHER> check this",
  thread_ts: "5.0",
  ts: "6.0",
  user: "U0OWNER",
};

/** Whether `polled` with these fields changed is not a mention. */
const notMention = (changed: Partial<typeof polled> & { subtype?: string }) =>
  Option.isNone(polledMention({ ...polled, ...changed }, "C", AUDIENCE));

describe("polledMention", () => {
  test("an owner's message naming the app is a mention", () => {
    expect(
      Option.getOrUndefined(polledMention(polled, "C0CHAN", AUDIENCE))
    ).toEqual({
      channel: "C0CHAN",
      text: "<@B0OTHER> check this",
      thread_ts: "5.0",
      ts: "6.0",
      type: "app_mention",
      user: "U0OWNER",
    });
  });

  test("someone else, a subtype or no mention is not", () => {
    expect(notMention({ user: "U0PEER" })).toBe(true);
    expect(notMention({ subtype: "bot_message" })).toBe(true);
    expect(notMention({ text: "no mention" })).toBe(true);
  });

  test("slackTs is seconds with six decimals", () => {
    expect(slackTs(1_700_000_000_123)).toBe("1700000000.123000");
  });
});
