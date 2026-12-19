<div align="center">

<img src="images/icon.png" alt="Context Intelligence logo" width="76" height="76" />

# Context Intelligence for Orca

**See what fills your coding agent's context window, why the prompt cache missed, when it will compact, and what each session costs, right in Orca's sidebar. 0 extra LLM tokens.**

[![CI](https://github.com/souhhcong/orca-context-intelligence/actions/workflows/ci.yml/badge.svg)](https://github.com/souhhcong/orca-context-intelligence/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/v/tag/souhhcong/orca-context-intelligence?label=version&color=4c8bf5)](https://github.com/souhhcong/orca-context-intelligence/tags)
[![Zero Runtime Dependencies](https://img.shields.io/badge/runtime%20dependencies-zero-22c55e)](package.json)
[![LLM Overhead](https://img.shields.io/badge/LLM_overhead-0_tokens-4c8bf5)](docs/MANUAL.md#local-data-and-permissions)
[![License: MIT](https://img.shields.io/badge/license-MIT-a1a1aa)](LICENSE)

<br />

<img src="images/preview-overview.png" alt="Context Intelligence Overview tab" width="270" />
<img src="images/preview-history.png" alt="Context Intelligence History tab" width="270" />
<img src="images/preview-cache.png" alt="Context Intelligence Cache tab" width="270" />

</div>

---

## Highlights

- **Context & Hogs**: tokens split by tool and category, per-call turn history, and the biggest tool results, for Antigravity, Claude Code and Codex.
- **Cache Forensics**: hit rate, learned TTL, a survival curve, and the cause of each miss.
- **Compaction**: the Auto limit, learned or observed where the agent compacted, a compact alert, and turns left until full.
- **Cost, Quota & Subagents**: session cost, cache savings, live account quota for six agents, and subagent rollups.
- **Follows Orca**: the agent tab you focus, Orca's theme and font, and an Activity panel for every agent Orca runs (detailed telemetry for 20).
- **On-device**: transcripts never leave your machine; only quota reads contact the provider, and the update check asks GitHub for release tags.
- **One-click update**: the panel offers new releases and updates itself with `orca plugin update`.

## Install

```bash
orca plugin install souhhcong/orca-context-intelligence
```

Approve its access when Orca asks, then open **Context** or **Activity** from Orca's right sidebar.

## Manual

Reference in [`docs/MANUAL.md`](docs/MANUAL.md):

- [Panels](docs/MANUAL.md#panels)
- [Supported agents and coverage](docs/MANUAL.md#supported-agents-and-coverage)
- [Account quota](docs/MANUAL.md#account-quota)
- [Local data and permissions](docs/MANUAL.md#local-data-and-permissions)
- [Development and releasing](docs/MANUAL.md#development-and-releasing)

## License

[MIT](LICENSE) © 2026 souhhcong
