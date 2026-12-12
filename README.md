# SupaBeast Remote MCP & Companion Skill

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

Connect **Claude Code**, **Cursor**, **Codex CLI**, **Gemini CLI**, **Antigravity**, **OpenCode**, and **T3 Code** to your live Supabase PostgreSQL production performance evidence — read-only, zero customer row access, and zero BYOK LLM keys.

Remote MCP endpoint: **`https://app.supabeast.com/mcp`**

## Quick Start (Recommended)

Run one command from your project directory to sign in, connect your Supabase project (auto-enabling Remote MCP), optionally link GitHub, configure detected coding agents, and install the companion `SKILL.md`:

```bash
npx @supabeast/mcp
# or
npx supabeast init
```

Manage your cloud connection or inspect local setup at any time:

```bash
npx supabeast login              # Authenticate CLI via browser PKCE
npx supabeast connect supabase   # Authorize Supabase & enable Remote MCP
npx supabeast connect github     # Link a GitHub repository & branch
npx supabeast status             # Show workspace, Supabase, and environment state
npx supabeast --check            # Verify live OAuth discovery and local client configs
npx supabeast logout             # Revoke and clear local CLI session
```

### Useful Options

| Flag | Description |
| --- | --- |
| `--setup` | Force interactive/cloud setup even in non-TTY scripts |
| `--local-only` | Configure local coding agents and `SKILL.md` only (skip cloud setup) |
| `--open` | Open the default browser automatically without waiting for Enter |
| `--no-browser` | Print portable authorization URLs without launching a browser |
| `--project <ref>` | Select Supabase project ref (or name) non-interactively |
| `--repo <owner/repo>` | Link a specific GitHub repository (`owner/repo`) |
| `--branch <name>` | Deployed Git branch running against your connected database |
| `--root <path>` | Optional subdirectory path inside the linked GitHub repo |
| `--skip-github` | Skip optional GitHub repository linking during `init` |
| `-y, --yes` | Accept detected local defaults without extra confirmation prompts |
| `--client claude,cursor,codex,gemini,antigravity,t3,opencode` | Target specific clients (or `all`) |
| `--scope project` | Write project-local config instead of user home |
| `--skill-only` | Install only `SKILL.md` |
| `--mcp-only` | Configure only Remote MCP |
| `--dry-run` | Preview local changes without touching files |
| `--check` | Verify Remote MCP discovery and local setup |
| `--json` | Emit JSON output |

## Per-Client Setup

### Cursor (1-Click Install)

[Install SupaBeast MCP in Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=supabeast&config=eyJ1cmwiOiJodHRwczovL2FwcC5zdXBhYmVhc3QuY29tL21jcCJ9) or run `npx @supabeast/mcp --client cursor`. ([Guide](./docs/clients/cursor.md))

### Claude Code

```bash
claude mcp add --transport http supabeast https://app.supabeast.com/mcp
```

Or `npx @supabeast/mcp --client claude` to install both Remote MCP and `~/.claude/skills/supabeast/SKILL.md`. ([Guide](./docs/clients/claude-code.md))

### Codex CLI

```bash
codex mcp add supabeast --url https://app.supabeast.com/mcp
```

Or `npx @supabeast/mcp --client codex` to update `config.toml` and `~/.agents/skills/supabeast/SKILL.md`. ([Guide](./docs/clients/codex.md))

### Gemini CLI

```bash
gemini mcp add --transport http supabeast https://app.supabeast.com/mcp
```

Or `npx @supabeast/mcp --client gemini` to update `~/.gemini/settings.json` (`httpUrl`) and install `~/.gemini/skills/supabeast/SKILL.md`. ([Guide](./docs/clients/gemini-cli.md))

### Antigravity

Run `npx @supabeast/mcp --client antigravity` (mints a 30-day read-only revocable Bearer token into `~/.gemini/config/mcp_config.json`), or add `{ "serverUrl": "https://app.supabeast.com/mcp" }` and authenticate in **Antigravity App → Customizations → Installed → MCP Servers**. ([Guide](./docs/clients/antigravity.md))

### OpenCode

Add `supabeast` under `mcp` in `opencode.json` (`{ "type": "remote", "url": "https://app.supabeast.com/mcp" }`), or run `npx @supabeast/mcp --client opencode`. ([Guide](./docs/clients/opencode.md))

### T3 Code

Run `npx @supabeast/mcp` (or `npx @supabeast/mcp --client t3`) to auto-detect T3 Code's Antigravity profile(s), provision a 30-day read-only revocable Bearer token into `~/.t3/userdata/providers/antigravity/<profile>/config/mcp_config.json`, and install `~/.agents/skills/supabeast/SKILL.md`. Or generate a connection token on [SupaBeast Connections](https://app.supabeast.com/connections). ([Guide](./docs/clients/t3-code.md))

## What the Read-Only Toolset Gives Your Agent

Once connected, ask your coding agent: *"List my top production hotspots with SupaBeast."*

- **`get_production_hotspots`** — Top slow queries and RPCs with your exact PostgreSQL `major.minor` version
- **`inspect_table_context`** — Table schema, indexes, foreign-key coverage, tuple write load, and RLS policy metadata (never rows)
- **`trace_rpc`** — PL/pgSQL, view `security_invoker`, `SECURITY DEFINER`/`INVOKER`, and RLS dependency graph
- **`explain_query`** — Timeout-capped `GENERIC_PLAN` structural query plans (never `EXPLAIN ANALYZE`)
- **`get_health_signals`** — Supabase Advisor lints, active/blocked locks, and API/Auth/Storage/Edge error comparisons
- **`list_findings` / `get_finding`** — Qualified findings and Day-1 catalog leads
- **`list_improvements`** — Zero-argument overview of auto-detected production changes, verified speedups, `calls_reduced` wins, regressions, active observations, and shareable `speed_receipt_url` links
- **`get_before_after` / `record_deployment`** — Matched before/after production comparisons (by finding, hotspot, or `deployment_event_id`), plus an optional manual rollout override

See [skills/supabeast/SKILL.md](./skills/supabeast/SKILL.md) for the complete agent workflow and [SECURITY.md](./SECURITY.md) for the read-only security architecture FAQ.

## Share a Day-1 Hotspot Snapshot

Ask your agent *“Give me a copyable Hotspot Snapshot of my top production query.”* You can do this before deploying a fix. For example, a first sample might produce the following Markdown.

```markdown
### SupaBeast Hotspot Snapshot

One query accounted for **83.33%** of execution time across comparable statements in this sample.

**100 calls** · **25 ms** per call on average

Cumulative baseline · PostgreSQL 17.6 · [SupaBeast](https://supabeast.com)
```

`get_production_hotspots` summarizes the top query in the cumulative baseline or sampled intervals. For an RPC, ask for a snapshot of its dependency trace. `trace_rpc` reports routine and relation counts without attributing runtime. Use a Speed Receipt to show a measured improvement after deployment.

Only the `snapshot_markdown` field is intended for sharing directly from the tool response. It omits SQL, names and identifiers. Review the metrics and PostgreSQL version before copying them. If there is insufficient evidence, no snapshot is available.

### Download a card or create a public link

Ask *“Show me the PNG preview for this snapshot.”* Open the private `snapshot_preview_url` in the original workspace within 24 hours. If it expires, request a fresh snapshot.

1. Choose **Download PNG** to save a 1200×630 card without publishing anything.
2. To share online, a workspace owner or admin can choose **Create public link**, then **Copy link**. Anyone with that public URL can view and download the card. Keep the preview URL private.
3. To stop sharing, open the public page and choose **Manage link** → **Revoke link**. This disables the page and PNG. Previously saved images and cached social previews can remain.

## Verified Speedups

[Verified Speedups](https://supabeast.com/speedups/) shows up to 50 recent, opt-in Speed Receipts. Each entry shows the optimization category, before and after mean latency and call counts, percentage change, and PostgreSQL version. It omits identifiers, SQL and the receipt link.

To contribute, open an eligible Speed Receipt in **Overview**. Create an anonymized link if needed, then choose **Publish to ledger** and confirm. Only a workspace owner or admin can publish. Sharing a link or receiving a receipt by email leaves the result off the ledger.

Use **Overview → Manage public listings** to remove a result and keep the receipt link active. Revoking the link also removes the result. Copies saved elsewhere may remain.

## Security & Privacy

SupaBeast is built around strict read-only metadata inspection. Read the full [Read-Only Security & Privacy Architecture FAQ](./SECURITY.md) — covering zero row access, zero PII literal storage, 1s/5s statement timeouts, and instant OAuth revocation.

## License

MIT © SupaBeast-Org. See [LICENSE](./LICENSE).
