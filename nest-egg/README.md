# nest-egg

See your usage while you work in the Claude desktop app's Code tab: how full the context is, how much of your limits you have used, when the prompt cache expires, and about how much each session costs.

[简体中文说明](README.zh-CN.md)

> [!IMPORTANT]
> **Automatic keep-warm is on by default in 0.11.0.** Each session can renew up to five times per idle period. Claude Code resends the previous main request's context to the model. This can use subscription quota or incur charges. For statistics only, run `/nest-egg warm auto off` after installing.
>
> **Local records** defaults to **Live only**. It controls file access independently of keep-warm. Upgrades within the same marketplace respect saved off settings. If you switch marketplaces, check your settings with `/nest-egg warm auto`.

## What you get

| Where | What it shows |
| --- | --- |
| Usage bar, above the message box | Context, 5-hour and weekly limits and when they reset, cache countdown, this turn's requests and output. At the end, a hint when auto-compaction is near, or when the conversation was last compacted |
| Under each reply | Requests, time, about how much of the 5-hour and weekly limits it used, tokens and cache hit rate of that turn |
| Spinner line | Counts so far, while Claude is replying |
| Usage panel | This session's estimated cost, where it went, every turn and every request, and a 7-day or 30-day chart of all sessions on this computer |
| Alerts | Context nearly full, a limit nearly used up, the cache about to expire, a request that rewrote a lot of cache, and how to bring the bar back after you take back a message |
| Badge beside the message box | One percentage of your choice. Off by default |

You can turn off or trim every part in the settings panel, and drag the items of the usage bar into the order you like. The interface is in English or Simplified Chinese.

## Install

Use the Claude Code CLI and a local session in the Claude desktop app’s Code tab. The plugin has been tested in isolation on macOS with Claude Code 2.1.353 and 2.1.358. Windows is untested.

If you installed 0.10.x, [migrate the old installation](#migrate-from-an-older-marketplace) first. Clone or extract the full repository into a directory you intend to keep as a local marketplace. From the repository root containing `.claude-plugin/marketplace.json`, run these commands in a terminal. Keep the trailing slash in the first command.

```sh
claude plugin marketplace add ./
claude plugin install nest-egg@nest-egg
```

Open a new local Code session in the desktop app.

### Migrate from an older marketplace

Version 0.11.0 names the marketplace `nest-egg`. Skip these steps if the installed ID is already `nest-egg@nest-egg`.

1. Note your preferences, stop automatic keep-warm in the old version and close its sessions to avoid duplicate requests.
2. Run `claude plugin list` and `claude plugin marketplace list` to check the old ID, scope and source. For a default user installation, replace `OLD_NAME` below with the old marketplace name. Remove the marketplace only if it points to the old nest-egg repository and contains no other plugins you need.

   ```sh
   claude plugin uninstall nest-egg@OLD_NAME --keep-data
   claude plugin marketplace remove OLD_NAME --scope user
   ```

3. Follow the [install steps](#install). The `--keep-data` flag preserves the old data directory. The new ID may start with fresh settings. Review local records and keep-warm with `/nest-egg settings` in a new session. For statistics only, run `/nest-egg warm auto off` first.

## Use

- **More** on the bar, or `/nest-egg`: open the usage panel.
- **Settings** on the bar, or `/nest-egg settings`: choose what each place shows, the alert levels, keep-warm and the language.
- `/nest-egg help`: list every command.

## Auto-compact hint

When a conversation is nearly full, Claude Code replaces its earlier part with a summary. This is called auto-compaction. The bar says so beforehand, and otherwise shows when the conversation was last compacted. Both are at its end unless you move them:

- `Auto-compacts in 44k`: compaction runs after 44k more tokens. Shown once less than 12% is left.
- `About to auto-compact`, `Next message compacts first`: the line is reached, and compaction runs before the next request.
- `Compacts after 1h idle`: for a conversation over 200k tokens, Claude Code has written a summary while you were away. If you send a message about an hour or more after the last reply, it switches to that summary. Send one before then to go on with the full conversation.
- `Auto-compacted 23:41`: when it was last compacted. Yellow during the turn that followed, gray once you send another message. After your own `/compact` it reads `Compacted 23:41`.

If you turned auto-compaction off in Claude Code, the first three never appear.

## Choose which local records to read

Open **Settings → Local records**. The choice applies to sessions sharing this plugin's storage.

| Option | What it enables |
| --- | --- |
| Live only (default) | Uses engine readings for the bar, spinner, limits, cache countdown and live totals. Skips transcript files. The panel shows the engine's session estimate when available. |
| This session | Reads the current transcript, subagents and side calls for reply footers and request details. The first line of a user message can appear as a title. The unsend alert checks whether the last message is still present. |
| All projects | Also reads other local projects for 7-day and 30-day charts and per-turn quota shares. Turning off the footer or hiding both shares stops scans for shares. |

Narrowing access stops further scans. To switch to Live only and remove chart and share estimates from plugin storage, use `/nest-egg clear-stats confirm`. Original transcripts stay in place. Re-enabling access can rebuild the estimates.

## Automatic and manual keep-warm

Each renewal asks Claude Code to resend the session's previous main request, including conversation and project context, with a short prompt. This uses quota and can incur charges. A miss may rewrite the entire prefix. Local records controls file access for statistics independently of keep-warm.

| Command | Action |
| --- | --- |
| `/nest-egg warm auto` | Check status, the next renewal time and estimated usage |
| `/nest-egg warm auto on` | Enable up to five successful renewals per idle period if no count was set. You can also enable just one session in settings |
| `/nest-egg warm auto 2` | Choose a limit of 1 to 24 renewals per idle period |
| `/nest-egg warm auto off` | Stop automatic renewals and scheduled tests across sessions, clearing positive overrides. The settings panel also has a stop-all button |
| `/nest-egg warm` | Send a single manual renewal without changing the automatic setting |
| `/nest-egg warm test` | Explicitly schedule a renewal and a probe, even when automatic renewal is off |
| `/nest-egg warm result` or `/nest-egg warm cancel` | View the result or cancel the running test in this session |

Automatic renewals apply to 1-hour caches. The check runs 5 minutes before expiry, or 2 minutes before for contexts of at least 200k tokens. A usable precomputed summary prevents renewal. Each session counts independently. Hiding the bar leaves the setting unchanged.

Each call has a 16-token output limit. Errors such as 400, 401, 402, 403 and 429 stop automatic attempts for the idle period. Only a timeout or selected server errors with zero recorded usage can be retried, with three attempts total per renewal. Stopping a call cannot undo usage already incurred. Other windows sync within about 30 seconds and scheduled calls recheck settings before sending. A failed save pauses automatic keep-warm here and shows a warning. Other windows may retain their previous choices.

## Data and storage

- Statistics make no model calls. The plugin has no telemetry server. Keep-warm calls the model through Claude Code.
- Claude Code's local plugin store holds preferences, recent quota readings, estimates, chart totals, renewal totals and test results. New tests use the session ID. Statistics omit message text and titles from storage. Claude Code can save live counts with a conversation.
- Automatic language detection checks Claude Code preferences and the system language. It may run `defaults read -g AppleLanguages` on macOS or `reg query "HKCU\Control Panel\International" /v LocaleName` on Windows. Linux uses `LANG`.
- Check whether your plan and organization allow automated requests. For statistics alone, run `/nest-egg warm auto off` and skip manual renewals and tests.

## About the costs

The plugin uses standard API prices as of 2026-12-23. Renewals use the actual model and cache lifetime. Unknown prices display as a dash. Existing renewal totals retain their earlier estimates. The engine estimate in Live only mode covers a different set of background calls. Do not add the two estimates. Check the account page for actual usage and charges.

Each turn's shares of the 5-hour and weekly limits are estimates too. Claude Code reports one percentage per limit for the whole account and none for a single turn, so nest-egg works the shares out from the cost. They come out too high if you also use the same account on another computer or on claude.ai. After you install nest-egg, the 5-hour share first appears once 5% of the 5-hour limit is used, and the weekly share once the weekly percentage has gone up twice.

## License

[MIT](LICENSE)
