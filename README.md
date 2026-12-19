# Context Intelligence for Orca

A native Orca sidebar for context, cache, token, and cost telemetry from supported agent session logs.

![The Context panel beside its turn history](images/cover.png)

Install it from Orca's community plugins (Settings → Plugins), or with `orca plugin install souhhcong.context-intelligence --catalog community`.

## Telemetry

- **Activity panel:** Orca's normalized Agent Session History supplies aggregate token and message totals for all agents Orca exposes, without provider-specific parsing.
- **Antigravity:** uses the existing Context Intelligence parser for context breakdowns, cache misses and TTL learning, compaction analysis, cost, subagent rollups, and live account quota. Quota is refreshed with `agy usage --json`; session transcripts are not passed to that command.
- **Codex:** reads native account rate limits through Codex's read-only `app-server` `account/rateLimits/read` request. The request uses Codex's existing local login and does not submit a prompt.
- **Claude Code, Gemini CLI, GitHub Copilot, and Kimi:** issue account-usage requests through their quota endpoints using existing local sign-in state. These requests retrieve usage data only and never submit prompts.
- **Other supported local logs:** uses provider-reported input, cached-input, cache-write, reasoning, output, model, and timing metrics to build turn history, cache and TTL analysis, context estimates, and cost estimates. The context bar separates new input, cached input, and cache writes where the provider reports them; source logs do not expose Antigravity's file/tool category attribution or context hogs.
- **Current sources:** Antigravity, Claude Code, Codex, OpenCode, Gemini CLI, pi, Hermes, DeepSeek Harness, ZCode, GitHub Copilot, OMP, Prime Agent, OpenClaw, Qoder CLI, Kimi, Muse, Devin, Jcode, Droid, and Qwen Code.
- The provider picker scans up to 250 recent sessions per source, with a one-year age limit.

Prompt-category breakdowns, tool-level context attribution, subagent relationships, provider quota data, and opt-in agent guardrails are not available for every provider in Orca. The Context panel marks this reduced coverage rather than presenting inferred categories or quota values as measured data. Orca agents without a listed local-log adapter still appear in the Activity panel, but do not yet have detailed context/cache telemetry.

Live quota requests are implemented for six of the ten selected sources: Antigravity, Claude Code, Codex, Gemini CLI, GitHub Copilot, and Kimi. Claude Code and GitHub Copilot use account-usage endpoints that may change independently of their CLIs. Qwen Code reports quota as unavailable through the supported worker interface. OpenCode, pi, and Hermes can use different model providers, so their account quota cannot be inferred from the agent name and is not requested.

## Local data and permissions

The trusted worker reads supported agent session logs directly on this computer so it can access provider token and cache fields that Orca's normalized history API omits. It also uses Orca's `history:read` and `workspace:read` APIs to identify the current session when possible. Because those APIs name the focused workspace but not the tab inside it, the worker also reads, read-only, which agent chat tab is focused from Orca's own saved state (`profiles/<profile>/profile-state.db` and `agent-session-domain.db` in Orca's data folder): only tab and session ids, never tab titles or chat content. If that state is missing or laid out differently, the meter falls back to the agent whose transcript changed last. Session transcripts and per-session usage are processed on-device and are not uploaded. Quota reads for the six listed sources may contact the provider to retrieve account limits, using locally saved agent or GitHub CLI credentials; no transcript or prompt is sent. Credentials are used only for the quota request and are not logged or persisted by the plugin. Trusted workers run with the user's account access; review the source and approve the plugin before enabling it.

## Development

```sh
orca plugin dev load .
npm test
npm run test:ui
orca plugin validate .
```

The Playwright UI suite runs in Chromium; install its browser once with `npx playwright install chromium`.

The marketplace images in `images/` are the real panels fed a made-up session; regenerate them with `node scripts/listing-images.mjs`. To release, bump `version` in `orca-plugin.json` and push a matching `vX.Y.Z` tag: the community catalog lists the newest tag.

Provider adapters are vendored from Orca Turn Metrics under `vendor/orca-turn-metrics/`; its MIT license is included there. Third-party notices are in `THIRD_PARTY_NOTICES.md`.

## License

MIT
