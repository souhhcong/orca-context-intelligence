# Context Intelligence for Orca: manual

- [Panels](#panels)
- [Supported agents and coverage](#supported-agents-and-coverage)
- [Account quota](#account-quota)
- [Local data and permissions](#local-data-and-permissions)
- [Development and releasing](#development-and-releasing)

## Panels

Both panels open from Orca's right sidebar.

- **Context** follows the agent session you're working in: the agent tab focused in Orca, or in a workspace with several agents, the one that wrote last. Pick any other session from the dropdown.
  - **Overview:** context used against the model's window, split by category; a compact alert whose limit you can pick (Auto, or a size); the cache, cost and quota, output, and subagents.
  - **History:** each model call charted, the selected turn's details, and the biggest tool results in the context ("context hogs").
  - **Cache:** how long the provider's prompt cache stays warm, learned from your pauses, and why each miss happened.
  - **Settings:** what the panel reads on this device, and which agents have quota.
- **Activity** totals sessions, messages and tokens for every agent Orca knows about, from Orca's own session history.
  - **Startup context by bot:** for each bot (an Orca bot, shown with its mascot and name, or else one agent in one folder, shown with the agent's logo), the prompt of a session's first model call (system prompt, tool and MCP definitions, memory files such as CLAUDE.md, and the first message), averaged over its sessions. Every later call re-sends it, so the row also shows what share of the bot's input that resending is and a floor on what it cost (one full send, then each resend at the cache-read rate). Each bot is compared with the median of the same agent's other bots, since agents differ several-fold in what they load by design; bots at 2× or more are flagged and listed first. Read from local logs; sessions whose first call was trimmed from the log are left out.

The panels use Orca's theme and font.

## Supported agents and coverage

Supported local logs: Antigravity, Claude Code, Codex, OpenCode, Gemini CLI, pi, Hermes, DeepSeek Harness, ZCode, GitHub Copilot, OMP, Prime Agent, OpenClaw, Qoder CLI, Kimi, Muse, Devin, Jcode, Droid and Qwen Code. The session picker scans up to 250 recent sessions per source, up to a year old.

| | Antigravity | Claude Code, Qoder CLI | Codex | Other sources |
|---|---|---|---|---|
| Context, cache, TTL and cost per call | ✓ | ✓ | ✓ | ✓ |
| Breakdown by tool and context hogs | ✓ | ✓ | ✓ | |
| Compactions and cache-miss causes | ✓ | ✓ | ✓ | |
| Subagent rollups | ✓ | ✓ | | |

- **Antigravity** uses the Context Intelligence parser shared with the [Antigravity plugin](https://github.com/souhhcong/antigravity-context-intelligence).
- **Claude Code, Qoder CLI and Codex** transcripts are converted call by call into the same analysis. For Claude Code, the Auto compaction limit comes from where it actually compacted; Codex reasoning-effort changes are reported as such, not as an expired cache.
- **Other sources** use the input, cached-input, cache-write, reasoning and output figures each provider reports. Their logs don't say which tool added what, so the panel shows reduced coverage instead of inferring categories.

Agents Orca knows about without a local-log adapter still appear in the Activity panel.

## Account quota

Live quota is read for six agents. No prompt or transcript is sent.

- **Antigravity:** `agy usage --json`.
- **Codex:** Codex's read-only `app-server` request `account/rateLimits/read`, with Codex's own login.
- **Claude Code, Gemini CLI, GitHub Copilot and Kimi:** their account-usage endpoints, with the agent's saved login (the GitHub CLI's for Copilot). The Claude Code and Copilot endpoints can change independently of their CLIs.

OpenCode, pi and Hermes can each use different model providers, so their quota can't be inferred and isn't requested. Qwen Code has no supported read-only quota interface.

## Local data and permissions

- **Session logs:** the trusted worker reads agents' session logs on this computer, because Orca's session history API leaves out per-call token and cache figures. Transcripts and usage are processed on-device and never uploaded.
- **Orca's APIs:** `history:read` and `workspace:read` identify the current session and workspace.
- **Orca's saved tab state:** those APIs name the focused workspace but not the tab inside it, so the worker also reads, read-only, which agent chat tab is focused from Orca's own state (`profiles/<profile>/profile-state.db` and `agent-session-domain.db` in Orca's data folder). It reads tab and session ids only, never tab titles or chat content. If that state is missing or laid out differently, the panel follows the agent that wrote last.
- **Orca bots and artwork:** for the Activity panel's startup list, the worker reads each Orca bot's `bot.json` (id, name, agent and avatar) in `~/.orca/bots/<folder>`, read-only; a session run in a bot's folder is listed under that bot. The bot's mascot, and for other sessions the agent's logo as Orca's sidebar draws it, are read from the installed Orca app itself, so none of Orca's artwork ships with the plugin. If one can't be found, the row shows the bot's initial or the agent's tag instead.
- **Quota requests** contact the provider with locally saved agent or GitHub CLI credentials. Credentials are used only for that request and are never logged or stored by the plugin.
- **Update check:** an install from GitHub asks GitHub for this repository's version tags at most every 6 hours (no credentials, nothing about you or your sessions); a catalog install reads Orca's own catalog copy on disk, and a folder install reads its folder's `orca-plugin.json`. Uncheck **Settings → Check for updates** to stop it. **Update** runs `orca plugin update souhhcong.context-intelligence` for this plugin only. If the new release asks for more access, Orca refuses and the panel shows the `--approve` command for you to review and run; the plugin never approves for you. A development copy (`orca plugin dev load`) has no Update button.

A trusted worker runs with your user account's access: review the source and approve the plugin before enabling it.

## Development and releasing

```sh
orca plugin dev load .
npm test
npm run test:ui
orca plugin validate .
```

The Playwright UI suite runs in Chromium; install it once with `npx playwright install chromium`.

The images in `images/` are the real panels fed a made-up session; regenerate them with `node scripts/listing-images.mjs`. `node scripts/smoke-sources.mjs` checks every source against the logs on this machine.

To release, bump `version` in `orca-plugin.json` and push a matching `vX.Y.Z` tag: Orca's community catalog lists the newest tag.

Provider adapters are vendored from Orca Turn Metrics under `vendor/orca-turn-metrics/`, with its MIT license. Third-party notices are in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
