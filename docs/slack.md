# Slack

Talk to the bot from Slack. Mention the app in a channel, or write to it in its DM, and the answer comes back in the thread. Only you, the owner, are answered. Everybody else is ignored, because a run has your powers.

The Slack app is a separate process, `apps/slack`, next to the bot. It takes events over Socket Mode, runs them through the bot's [HTTP API](http-api.md) (`runs.create`, then `runs.get` until the run ends) and posts the answer with the app's own bot token. It needs no public URL and no change to the bot itself.

## Set it up

1. Turn on the [HTTP API](http-api.md#turn-it-on) (`API_ENABLED=true`). A reverse proxy is not needed when the Slack app runs on the same server.
2. Make a key with `/apikeys` in your private chat with the bot. Runs started with it act as you.
3. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App** → **From a manifest**, pick the workspace and paste [`deploy/slack-manifest.yml`](../deploy/slack-manifest.yml). Change the name if you like.
4. **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes**, scope `connections:write`. Copy the `xapp-…` token.
5. **Install App** → **Install to Workspace**. Copy the **Bot User OAuth Token**, `xoxb-…`. A workspace that restricts apps sends the install to an admin for approval first.
6. In Slack, open your profile → ⋯ → **Copy member ID** (`U…`).
7. Put the values in a file only you can read, such as `~/.config/slack.env` (`chmod 600`):

   ```bash
   SLACK_APP_TOKEN=xapp-...
   SLACK_BOT_TOKEN=xoxb-...
   SLACK_USER_ID=U...
   BOT_API_KEY=pab_...
   ```

8. Install the unit: copy [`deploy/slack.service`](../deploy/slack.service) to `~/.config/systemd/user/`, fix its paths, then `systemctl --user daemon-reload && systemctl --user enable --now slack`. The journal says `Slack app is U…, B…` and `Slack socket connecting`.
9. Invite the app to each channel where you want to mention it: `/invite @<app name>`. Its DM works without that.

To try it by hand: `bun run apps/slack/src/index.ts` with the variables set.

## Variables

| Variable | Required | What it does |
| --- | --- | --- |
| `SLACK_APP_TOKEN` | yes | App-level token, `xapp-…`, with `connections:write`. Opens the socket. |
| `SLACK_BOT_TOKEN` | yes | Bot token, `xoxb-…`. Posts answers and reads the channels the app is in. |
| `SLACK_USER_ID` | yes | Your Slack member id. The only person answered. |
| `BOT_API_KEY` | yes | A key from `/apikeys`. |
| `BOT_API_URL` | no | The bot's API, default `http://127.0.0.1:8787`. Set it when `API_PORT` is different or the bot runs elsewhere. |
| `SLACK_PROMPT_NOTE` | no | Text added to every prompt, such as what this workspace is for and what must not be said there. `{channel}` is replaced with the channel id. |
| `SLACK_POLL_SECONDS` | no | How often the mention fallback reads channels, default `15`. `0` turns it off. |

A missing or malformed required value stops the app at boot. The app also reads the repo's `.env`, but values from the unit's `EnvironmentFile` win.

For a second workspace, make a second app there, a second env file and a second copy of the unit under another name.

## How it behaves

- Each Slack message starts a fresh run with your `/settings` model and full powers (`profile: full`). It does not see earlier messages of the thread or your Telegram chat.
- The answer goes to the thread of the message. Markdown is turned into Slack's mrkdwn, and a long answer is split into several messages. The API keeps at most 8000 characters of an answer.
- Nothing is sent to Telegram (`deliver: never`). If the run asks to act on your Telegram account, the answer says that the action waits for your button in Telegram.
- When the bot is busy (all slots taken, or two of your API runs going) the app retries for about ten minutes before it answers with the error.
- The same message is answered once, whether it arrived as an event, as Slack's retry, or through the mention fallback. A restart does not start the same run twice: each message is sent with its own `Idempotency-Key`.

## Notes

- **Messages tab.** The manifest turns on the app's Messages tab and lets you write there. If Slack says "Sending messages to this app has been turned off", check **App Home** → **Show Tabs** → **Messages Tab** and "Allow users to send Slash commands and messages from the messages tab", then reinstall.
- **Mentions without an event.** Some Slack clients insert an app picked from the mention menu as an app entity, `<@B…>`, not as its bot user `<@U…>`, and Slack sends no `app_mention` for that. The fallback reads the channels the app is a member of every `SLACK_POLL_SECONDS` (top-level messages and threads active in the last 6 hours) and treats your message that mentions the app in either form, or any other app entity `<@B…>`, as a mention. It uses `conversations.history` and `conversations.replies`, so with many channels lower the frequency or turn it off and mention the bot user instead.
- **External people.** Only `SLACK_USER_ID` is answered. Members of other organizations in a shared channel, guests and other apps are ignored, also when they mention the app.
- **Permissions.** The app can read only the channels it was invited to and its own DM. `users:read` is in the manifest for completeness; the app does not call it today. Removing the app from a channel stops both mentions and the fallback there.
- **What the run may say.** A run has your full powers, and its answer is posted where anyone in the channel can read it. Say in `SLACK_PROMPT_NOTE` what belongs in this workspace and what does not.
