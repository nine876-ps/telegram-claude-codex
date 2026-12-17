import { RUN_RESULT_MAX_CHARS } from "@workspace/api";
import { clipError } from "@workspace/core/errors";
import { Option } from "effect";

import type { Answer } from "./bot-api";
import type { Request } from "./events";

/**
 * The prompt one Slack request runs with: the owner's message, then where it
 * came from, then the owner's own note about the workspace (`{channel}` in it
 * is the channel id).
 */
export const promptFor = (request: Request, note: Option.Option<string>) =>
  [
    request.text,
    `[Sent from Slack, channel ${request.channel}. Your answer is posted to the Slack thread.]`,
    ...Option.toArray(
      Option.map(note, (text) => text.replaceAll("{channel}", request.channel))
    ),
  ].join("\n\n");

/**
 * A finished run's answer as the thread shows it: the text, then a line when
 * the API cut it, then a line when account writes wait for the owner's
 * button in Telegram.
 */
export const replyText = (answer: Answer) => {
  const text = answer.text.trim();
  const lines = [text.length > 0 ? text : "(empty answer)"];
  if (answer.truncated) {
    lines.push(
      `_The answer was longer and is cut at ${RUN_RESULT_MAX_CHARS} characters._`
    );
  }
  if ((answer.pendingAccountActions ?? []).length > 0) {
    lines.push(
      "_Some actions on the Telegram account wait for your button in Telegram._"
    );
  }
  return lines.join("\n\n");
};

/** A failed request as the thread shows it, with secrets removed. */
export const failureText = (error: { readonly message: string }) =>
  `Could not answer: ${clipError(error.message)}`;
