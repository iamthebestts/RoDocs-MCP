# CLI Reference

Both `rodocs` and `rodocsmcp` binaries are installed by this package. GitHub-backed requests can be authenticated with `--github-token <token>` or `GITHUB_TOKEN` (the explicit CLI flag takes precedence).

## Modern Subcommands (v2.0)

### Start MCP Server / Daemon (`serve`)
Starts the MCP server over stdio, runs the shared TCP daemon, or connects as a daemon client bridge.

```bash
rodocs serve
rodocs serve --stdio --github-token "$GITHUB_TOKEN"
rodocs serve --daemon
rodocs serve --client
```

### Configure IDE / Agent Client (`setup`)
Writes or merges RoDocs MCP configuration for a supported client (`claude-code`, `claude`, `opencode`, `codex`, `gemini`, `cursor`, `vscode`).

```bash
rodocs setup claude-code
rodocs setup claude-code --local
rodocs setup codex --daemon
```

### API Reference (`api`)
Look up, list, or fuzzy-find Roblox engine API topics (`--json` supported on `api get`).

```bash
rodocs api get TweenService
rodocs api get TweenService --json
rodocs api find tweenserv
rodocs api list
```

### Creator Guides (`guides`)
Search, read, or list Roblox Creator Hub guides (`--json` supported on `guides list`).

```bash
rodocs guides search "data store"
rodocs guides get scripting/data/data-stores.md
rodocs guides list
rodocs guides list --json
```

### Seed Local Cache (`seed`)
Pre-populate the local SQLite store, BM25 indexes, and optional vector embeddings (`--no-embed` / `--skip-embeddings` or `RODOCS_SKIP_EMBEDDINGS=true` skips ONNX vector generation).

```bash
rodocs seed docs --no-embed
rodocs seed guides --no-embed
rodocs seed fastflags --no-embed
rodocs seed devforum --no-embed
rodocs seed all --no-embed
```

### Cache Management (`cache`)
Inspect cache path, record/vector/seed counts, or clear cached sources.

```bash
rodocs cache status
rodocs cache status --json
rodocs cache path
rodocs cache clear all
rodocs cache clear fastflags
```

### Diagnostics & Version (`doctor`, `version`)
Verify Node.js version, GitHub token, SQLite store, `sqlite-vec` availability, and seed statuses.

```bash
rodocs doctor
rodocs version
rodocs --version
```

### Help (`help`, `--help`, `-h`)
Displays general or topic-specific help.

```bash
rodocs --help
rodocs help api
rodocs help guides
rodocs help seed
rodocs help cache
```

---

## Global Options

| Flag | Description |
| :--- | :--- |
| `--github-token <token>` | Authenticates GitHub API and raw content requests. |
| `--json` | Emits machine-readable JSON where supported (`api get`, `guides list`, `cache status`). |
| `--no-embed`, `--skip-embeddings` | Skips vector embedding generation during `seed` (equivalent to `RODOCS_SKIP_EMBEDDINGS=true`). |
| `--help`, `-h` | Prints CLI help. |
| `--version`, `-v` | Prints package version. |

---

## Legacy Flags Compatibility

Legacy `rodocsmcp` flags remain supported for backward compatibility:

| Legacy Invocation | Equivalent Modern Command |
| :--- | :--- |
| `rodocsmcp` / `rodocsmcp --stdio` | `rodocs serve --stdio` |
| `rodocsmcp --daemon` | `rodocs serve --daemon` |
| `rodocsmcp --client` | `rodocs serve --client` |
| `rodocsmcp --setup <provider> [--local] [--daemon]` | `rodocs setup <provider> [--local] [--daemon]` |
| `rodocsmcp <Topic>` | `rodocs api get <Topic>` |
| `rodocsmcp --list` | `rodocs api list` |
| `rodocsmcp --find <query>` | `rodocs api find <query>` |
| `rodocsmcp --search-guide <query>` | `rodocs guides search <query>` |
| `rodocsmcp --guide <path>` | `rodocs guides get <path>` |
| `rodocsmcp --seed-docs` | `rodocs seed docs` |
| `rodocsmcp --seed-guides` | `rodocs seed guides` |
| `rodocsmcp --seed-fastflags` | `rodocs seed fastflags` |
| `rodocsmcp --seed-devforum` | `rodocs seed devforum` |
| `rodocsmcp --seed-all` | `rodocs seed all` |
| `rodocsmcp --metrics` | Prints collected in-process runtime metrics snapshot |
