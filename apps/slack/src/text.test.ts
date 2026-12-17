import { describe, expect, test } from "bun:test";

import { fromSlack, mentionsApp, splitMessage, toSlack } from "./text";

const APP = ["U0APP", "B0APP"];

describe("toSlack", () => {
  test("bold, headings, strike and links become mrkdwn", () => {
    expect(toSlack("**Done** and ~~old~~")).toBe("*Done* and ~old~");
    expect(toSlack("## Plan\ntext")).toBe("*Plan*\ntext");
    expect(toSlack("[docs](https://example.com/a?b=1&c=2)")).toBe(
      "<https://example.com/a?b=1&amp;c=2|docs>"
    );
  });

  test("&, < and > are escaped, a quote keeps its marker", () => {
    expect(toSlack("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
    expect(toSlack("> quoted")).toBe("> quoted");
  });

  test("code is left as written, apart from the escapes", () => {
    expect(toSlack("`**x**` and **y**")).toBe("`**x**` and *y*");
    expect(toSlack("```\n# not a heading\n**a** < b\n```")).toBe(
      "```\n# not a heading\n**a** &lt; b\n```"
    );
  });
});

describe("fromSlack", () => {
  test("the app's mention is removed, in either form", () => {
    expect(fromSlack("<@U0APP> what is new?", APP)).toBe("what is new?");
    expect(fromSlack("<@B0OTHER|app> hi", APP)).toBe("hi");
  });

  test("other members, channels, links and escapes are readable", () => {
    expect(
      fromSlack(
        "ask <@U0PEER> in <#C0GEN|general> about <https://example.com|this> &amp; <https://example.org>",
        APP
      )
    ).toBe(
      "ask @U0PEER in #general about this (https://example.com) & https://example.org"
    );
    expect(fromSlack("1 &lt; 2 <!here>", APP)).toBe("1 < 2 @here");
  });

  test("a bare mention reads as empty", () => {
    expect(fromSlack(" <@U0APP> ", APP)).toBe("");
  });
});

describe("mentionsApp", () => {
  test("its member id, its bot id or any app entity is a mention", () => {
    expect(mentionsApp("hey <@U0APP>", APP)).toBe(true);
    expect(mentionsApp("hey <@B0APP>", APP)).toBe(true);
    expect(mentionsApp("hey <@B0SOMEAPP|app>", APP)).toBe(true);
  });

  test("another member or plain text is not", () => {
    expect(mentionsApp("hey <@U0PEER>", APP)).toBe(false);
    expect(mentionsApp("hey U0APP", APP)).toBe(false);
  });
});

describe("splitMessage", () => {
  test("a short answer is one part, an empty one too", () => {
    expect(splitMessage("hi", 10)).toEqual(["hi"]);
    expect(splitMessage("", 10)).toEqual([""]);
  });

  test("a long answer is cut at a line break when there is one", () => {
    expect(splitMessage("aaaaaa\nbbbbbb", 10)).toEqual(["aaaaaa", "bbbbbb"]);
  });

  test("a long line is cut at the limit", () => {
    expect(splitMessage("abcdefghijkl", 5)).toEqual(["abcde", "fghij", "kl"]);
  });
});
