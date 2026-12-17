import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { failureText, promptFor, replyText } from "./reply";

const request = { channel: "C0CHAN", text: "status?", threadTs: "1", ts: "1" };

describe("promptFor", () => {
  test("the message, where it came from, then the note with its channel", () => {
    expect(
      promptFor(request, Option.some("Only project X here ({channel})."))
    ).toBe(
      "status?\n\n[Sent from Slack, channel C0CHAN. Your answer is posted to the Slack thread.]\n\nOnly project X here (C0CHAN)."
    );
    expect(promptFor(request, Option.none())).not.toContain("\n\nOnly");
  });
});

describe("replyText", () => {
  test("the answer, with notes for a cut answer and waiting actions", () => {
    expect(replyText({ text: " done ", truncated: false })).toBe("done");
    const noted = replyText({
      pendingAccountActions: [{ id: 1, kind: "send" }],
      text: "",
      truncated: true,
    });
    expect(noted).toStartWith("(empty answer)");
    expect(noted).toContain("cut at 8000");
    expect(noted).toContain("wait for your button");
  });
});

describe("failureText", () => {
  test("a secret in the error never reaches the thread", () => {
    expect(
      failureText({ message: "auth failed for Bearer pab_1_secret" })
    ).toBe("Could not answer: auth failed for [redacted]");
  });
});
