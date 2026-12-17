/**
 * Text between Slack and the bot. Slack sends message text with its own
 * markup (`<@U…>` mentions, `<url|label>` links, `&amp;` escapes) and renders
 * mrkdwn, not Markdown; the agent reads and writes plain Markdown.
 */

/** The most characters one Slack message carries before it is split. */
export const SLACK_MESSAGE_MAX_CHARS = 3800;

/** `&`, `<` and `>` are the only characters Slack wants escaped. */
const escapeSlack = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const unescapeSlack = (text: string) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** Code fences and inline code: left exactly as the agent wrote them. */
const CODE = /(?<code>```[\s\S]*?```|`[^`\n]+`)/u;

/** Every other part of a split on `CODE` is code. */
const CODE_STRIDE = 2;

/** Markdown outside code, as mrkdwn. */
const markdownToMrkdwn = (text: string) =>
  text
    // A quote's `>` is mrkdwn markup too, so it goes back unescaped.
    .replaceAll(/^&gt;[ \t]?/gmu, "> ")
    .replaceAll(/^#{1,6}\s+(?<title>.+?)\s*#*$/gmu, "*$<title>*")
    .replaceAll(/\*\*(?<bold>.+?)\*\*/gu, "*$<bold>*")
    .replaceAll(/__(?<bold>.+?)__/gu, "*$<bold>*")
    .replaceAll(/~~(?<struck>.+?)~~/gu, "~$<struck>~")
    .replaceAll(
      /\[(?<label>[^\]\n]+)\]\((?<url>https?:\/\/[^)\s]+)\)/gu,
      "<$<url>|$<label>>"
    );

/**
 * An agent's Markdown answer as Slack mrkdwn: `**bold**` and headings become
 * `*bold*`, `~~strike~~` becomes `~strike~`, `[label](url)` becomes
 * `<url|label>`. `&`, `<` and `>` are escaped everywhere, so text such as
 * `a <b>` is shown, not read as a link. Code is not touched otherwise.
 */
export const toSlack = (markdown: string) =>
  escapeSlack(markdown)
    .split(CODE)
    // `split` with a capture group alternates text and code, text first.
    .map((part, index) =>
      index % CODE_STRIDE === 0 ? markdownToMrkdwn(part) : part
    )
    .join("");

/** A member or app reference, `<@U…>` or `<@B…|name>`. */
const MEMBER = /<@(?<id>[A-Z0-9]+)(?:\|[^>]*)?>/gu;

/** The app's own ids, or any app entity (`B…`): all of them mean the app. */
const isApp = (id: string, appIds: readonly string[]) =>
  appIds.includes(id) || id.startsWith("B");

/**
 * A Slack message as the agent should read it: mentions of the app removed,
 * other members as `@U…`, channels as `#name`, links as `label (url)`, and
 * Slack's escapes undone. `appIds` are the app's own ids (its member id and
 * bot id); any `<@B…>` is an app entity and is removed too.
 */
export const fromSlack = (text: string, appIds: readonly string[]) =>
  unescapeSlack(
    text
      .replaceAll(MEMBER, (_whole, id: string) =>
        isApp(id, appIds) ? "" : `@${id}`
      )
      .replaceAll(/<#[A-Z0-9]+\|(?<name>[^>]*)>/gu, "#$<name>")
      .replaceAll(/<#(?<id>[A-Z0-9]+)>/gu, "#$<id>")
      .replaceAll(/<!(?<who>here|channel|everyone)(?:\|[^>]*)?>/gu, "@$<who>")
      .replaceAll(
        /<(?<url>(?:https?|mailto):[^|>]+)\|(?<label>[^>]+)>/gu,
        "$<label> ($<url>)"
      )
      .replaceAll(/<(?<url>(?:https?|mailto):[^>]+)>/gu, "$<url>")
  )
    .replaceAll(/[ \t]{2,}/gu, " ")
    .trim();

/**
 * Whether a message mentions the app: its member id, its bot id, or any app
 * entity `<@B…>`, which is how some clients insert an app picked from the
 * mention menu, and which Slack sends no `app_mention` for.
 */
export const mentionsApp = (text: string, appIds: readonly string[]) =>
  [...text.matchAll(MEMBER)].some((match) =>
    isApp(match.groups?.id ?? "", appIds)
  );

/** A line break this far into the limit or later is where a part ends. */
const MIN_PART_FRACTION = 0.5;

/**
 * Splits a long answer into Slack-sized messages, at the last line break of
 * each part when there is one in its second half, else at the limit. Never
 * returns an empty list: an empty answer is one empty part.
 */
export const splitMessage = (
  text: string,
  max: number = SLACK_MESSAGE_MAX_CHARS
) => {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const newline = rest.lastIndexOf("\n", max);
    const cut = newline > max * MIN_PART_FRACTION ? newline : max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/u, "");
  }
  parts.push(rest);
  return parts;
};
