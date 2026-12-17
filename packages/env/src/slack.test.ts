import { describe, expect, test } from "bun:test";

import { ConfigProvider, Effect, Exit, Option, Redacted } from "effect";

import { BOT_API_URL_DEFAULT, SlackConfig } from "./slack";

/** The Slack app's config as read from exactly these variables. */
const loadFrom = async (env: Record<string, string>) =>
  await Effect.runPromiseExit(
    Effect.gen(function* read() {
      return yield* SlackConfig;
    }).pipe(
      Effect.provide(SlackConfig.layer),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))
    )
  );

const REQUIRED = {
  BOT_API_KEY: "pab_1_test",
  SLACK_APP_TOKEN: "xapp-1-test",
  SLACK_BOT_TOKEN: "xoxb-test",
  SLACK_USER_ID: "U012ABCDEF",
};

describe("SlackConfig", () => {
  test("the required values alone load, with the defaults", async () => {
    const exit = await loadFrom(REQUIRED);
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) {
      expect(exit.value.apiUrl).toBe(BOT_API_URL_DEFAULT);
      expect(exit.value.pollSeconds).toBe(15);
      expect(Option.isNone(exit.value.promptNote)).toBe(true);
      expect(Redacted.value(exit.value.botToken)).toBe("xoxb-test");
    }
  });

  test("tokens swapped between the variables stop the boot", async () => {
    const exit = await loadFrom({
      ...REQUIRED,
      SLACK_APP_TOKEN: "xoxb-test",
      SLACK_BOT_TOKEN: "xapp-1-test",
    });
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a malformed member id or API URL stops the boot", async () => {
    const badId = await loadFrom({ ...REQUIRED, SLACK_USER_ID: "owner" });
    expect(Exit.isFailure(badId)).toBe(true);
    const badUrl = await loadFrom({ ...REQUIRED, BOT_API_URL: "localhost" });
    expect(Exit.isFailure(badUrl)).toBe(true);
  });

  test("a trailing slash is dropped from BOT_API_URL", async () => {
    const exit = await loadFrom({
      ...REQUIRED,
      BOT_API_URL: "https://bot.example.com/",
    });
    expect(Exit.isSuccess(exit) && exit.value.apiUrl).toBe(
      "https://bot.example.com"
    );
  });
});
