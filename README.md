<div align="center">

# RoDocsMCP

**Your AI writes broken Roblox code. Give it RoDocs.**

Typed scraper and MCP server for the Roblox Creator Hub API Reference and Guides.

<p>
  <a href="https://www.npmjs.com/package/rodocsmcp"><img src="https://img.shields.io/npm/v/rodocsmcp?style=flat-square" alt="npm version" height="20" /></a>
  <a href="https://www.npmjs.com/package/rodocsmcp"><img src="https://img.shields.io/npm/dm/rodocsmcp?style=flat-square" alt="npm downloads" height="20" /></a>
  <a href="https://github.com/iamthebestts/RoDocs-MCP/stargazers"><img src="https://img.shields.io/github/stars/iamthebestts/RoDocs-MCP?style=flat-square" alt="GitHub stars" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/rodocsmcp?style=flat-square" alt="license" height="20" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-green?style=flat-square" alt="node" height="20" /></a>
</p>

</div>

Your AI assistant does not know the current Roblox API. It guesses — and the guess compiles, looks right, and breaks in your game.

RoDocs fixes that. It gives MCP-compatible AI assistants structured access to the real Roblox API reference and Creator Hub guides, so the code they write uses methods that actually exist, with the right signatures.

![Demo](.github/assets/RoDocs%20preview.gif)

---

## Before / after

Ask an AI for a cross-server global leaderboard with MemoryStore SortedMap, with no docs connected:

```lua
-- What the AI invents without RoDocs
local map = MemoryStoreService:GetSortedMap("GlobalLeaderboard")

local items = map:GetTopAsync(10) -- ❌ does not exist
map:SetAsync(tostring(player.UserId), score) -- ❌ no expiration, no sortKey — nothing to sort by
```

With RoDocs connected, the AI checks `MemoryStoreSortedMap` first and writes the real API:

```lua
-- What the AI writes with RoDocs
local MemoryStoreService = game:GetService("MemoryStoreService")
local map = MemoryStoreService:GetSortedMap("GlobalLeaderboard")

-- Save a score — the sortKey is what the ordering uses
map:SetAsync(tostring(player.UserId), score, 86400, score)

-- Top 10, highest first
local items = map:GetRangeAsync(Enum.SortDirection.Descending, 10)
for rank, item in items do
	print(rank, item.key, item.value, item.sortKey)
end
```

Same model. Same prompt. The only difference is that one of them could read the documentation.

---

## Quick start — 30 seconds

```bash
npx rodocs setup claude-code
```

That is the whole install. Restart your AI client, then ask it something it would normally get wrong.

Supports `claude`, `claude-code`, `cursor`, `codex`, `gemini`, `vscode`, `opencode`, and `antigravity` — e.g. `npx rodocs setup claude-code`.

Then try:

> Build a cross-server global leaderboard with MemoryStore SortedMap: save a player's score and return the top 10.

Watch it call `get_api_reference` for `MemoryStoreSortedMap` before writing a single line.

<details>
<summary>Manual setup (JSON)</summary>

```json
{
  "mcpServers": {
    "rodocs": {
      "command": "npx",
      "args": ["-y", "rodocsmcp", "--stdio"]
    }
  }
}
```

If you need higher GitHub API limits or access to authenticated raw/content fetches, pass a GitHub PAT with `--github-token` or expose it through `GITHUB_TOKEN`.

```json
{
  "mcpServers": {
    "rodocs": {
      "command": "npx",
      "args": ["-y", "rodocsmcp", "--stdio", "--github-token", "YOUR_GITHUB_PAT"]
    }
  }
}
```

</details>

---

## What it gives your AI

- **API Reference** — exact classes, properties, methods, events, enums, and signatures from Roblox Creator Hub
- **Creator Hub Guides & Code Samples** — official tutorials and Luau examples
- **API Changelog & Diff** — track what changed between Roblox engine versions
- **DevForum & FastFlags** — search community solutions and engine flags

---

## MCP tools

All 14 tools are annotated as read-only and idempotent (`readOnlyHint: true`, `idempotentHint: true`). See [docs/mcp-tools.md](docs/mcp-tools.md) for full schemas and examples.

| Tool                      | Description                                                        |
| ------------------------- | ------------------------------------------------------------------ |
| `get_api_reference`       | Fetch API entry (with `memberFilter`, `memberKind`, `summaryOnly`) |
| `get_many_api_references` | Batch fetch (max 20)                                               |
| `list_api_names`          | List API names by kind/prefix/limit                                |
| `find_api_name`           | Resolve closest API name                                           |
| `search_guides`           | Search Creator Guides                                              |
| `get_guide`               | Fetch guide content                                                |
| `list_guides`             | List available guides (filterable by category/prefix/limit)        |
| `get_code_samples`        | Fetch code sample metadata                                         |
| `compare_api_members`     | Compare topic members                                              |
| `get_api_changelog`       | Inspect deprecations and notable tags                              |
| `roblox_search`           | Multi-source search across docs, guides, FastFlags, and DevForum   |
| `roblox_fastflags`        | Search local FastFlags (MaximumADHD)                               |
| `roblox_devforum`         | Search locally seeded curated DevForum solutions                   |
| `rodocs_status`           | Report local cache, seed progress, record & vector counts          |

---

## Troubleshooting

**Your AI client does not see the RoDocs tools**

Re-run the setup command, then restart the client — the setup output tells you when a restart is required for changes to take effect.

```bash
npx rodocs setup claude-code
```

**Results look incomplete, or a source returns nothing**

FastFlags and DevForum data live in a local cache that has to be seeded first. Check the state, then seed what is missing:

```bash
npx rodocs cache status
npx rodocs seed all --no-embed
```

From inside your AI client, the `rodocs_status` tool reports local cache, seed progress, record and vector counts.

**GitHub-backed fetches hit rate limits**

Pass a GitHub PAT with `--github-token` or set `GITHUB_TOKEN`. The explicit CLI flag takes precedence over `GITHUB_TOKEN`.

**Something else is wrong**

Run the built-in check before opening an issue — it covers Node, GitHub token, SQLite, `sqlite-vec`, and seed states:

```bash
npx rodocs doctor
```

---

## CLI

### Usage

```bash
# Modern subcommands (recommended)
npx rodocs serve
npx rodocs setup claude-code
npx rodocs api get TweenService
npx rodocs api find tweenserv
npx rodocs api list
npx rodocs guides search "data store"
npx rodocs guides get scripting/data/data-stores.md
npx rodocs seed fastflags --no-embed
npx rodocs seed all --no-embed
npx rodocs cache status
npx rodocs cache clear fastflags
npx rodocs doctor
npx rodocs --version

# Legacy aliases remain supported
npx rodocsmcp TweenService
npx rodocsmcp --list
npx rodocsmcp --stdio
```

### Commands

| Command                                 | Description                                                         |
| --------------------------------------- | ------------------------------------------------------------------- |
| `serve [--stdio\|--daemon\|--client]`   | Start MCP server, TCP daemon, or daemon bridge                      |
| `setup <provider> [--local] [--daemon]` | Configure MCP in IDE/editor                                         |
| `api get\|list\|find`                   | Query Roblox API reference                                          |
| `guides search\|get\|list`              | Query Roblox Creator Hub guides                                     |
| `seed <source\|all> [--no-embed]`       | Seed local cache (`docs`, `guides`, `fastflags`, `devforum`, `all`) |
| `cache status\|path\|clear [src]`       | Inspect or clear local SQLite + BM25 + vector cache                 |
| `doctor`                                | Check Node, GitHub token, SQLite, `sqlite-vec`, and seed states     |
| `--github-token <token>`                | Authenticate GitHub requests                                        |
| `--version` / `-v`                      | Print version                                                       |

### Authentication

GitHub-backed fetches accept either:

- the `--github-token <token>` CLI flag
- the `GITHUB_TOKEN` environment variable

The explicit CLI flag takes precedence over `GITHUB_TOKEN`.

---

## Programmatic API

```ts
import { scrapeTopic, scrapeMany, scrapeIndex, findClosestApiName } from "rodocsmcp";

await scrapeTopic("Actor");
await scrapeMany(["Vector3", "CFrame"]);
await scrapeIndex();
await findClosestApiName("tweenserv");
```

---

## Build from source

**Requirements:** Node.js >= 20.10.0, pnpm >= 10

```bash
git clone https://github.com/iamthebestts/RoDocs-MCP
cd RoDocs-MCP
pnpm install
```

### Development

```bash
pnpm dev
```

### Build

```bash
pnpm build
```

### Run built CLI

```bash
node dist/cli.js TweenService
node dist/cli.js --stdio
```

### Quality

```bash
pnpm typecheck
pnpm check
pnpm test
```

---

## How it works

- **API Reference**: Fetched from `Roblox/creator-docs` YAML files for classes, datatypes, enums, globals, and libraries
- **Guides**: Fetched and indexed from `Roblox/creator-docs` Markdown files
- **FastFlags & DevForum**: Locally seeded into SQLite (`WAL` mode) for fast offline queries
- **Search**: Persisted BM25 indexes (MessagePack) with alias normalization, Luau synonym resolution, and optional `sqlite-vec` hybrid semantic search (`multilingual-e5-small`)
- **Daemon**: Optional shared local TCP daemon (`rodocs serve --daemon` / `--client`) sharing a single store, scheduler, and background seed manager across IDE connections

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

If RoDocs saved you from debugging an API that never existed, a ⭐ helps other Roblox developers find it.

## License

[MIT](./LICENSE)
