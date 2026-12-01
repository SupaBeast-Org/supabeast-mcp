# @supabeast/mcp

Zero-dependency CLI to sign in to SupaBeast, connect your Supabase project, optionally link GitHub, enable the free, read-only **SupaBeast Remote MCP** (`https://app.supabeast.com/mcp`), configure coding agents, and install the companion `SKILL.md` workflow.

## Quick Start

```bash
npx @supabeast/mcp
```

Or specify your client explicitly:

```bash
npx @supabeast/mcp --client claude
npx @supabeast/mcp --client cursor
npx @supabeast/mcp --client codex
npx @supabeast/mcp --client opencode
```

Manage your workspace connection and check setup:

```bash
npx @supabeast/mcp login
npx @supabeast/mcp connect supabase
npx @supabeast/mcp connect github
npx @supabeast/mcp status
npx @supabeast/mcp --check
npx @supabeast/mcp logout
```

See the full documentation and Read-Only Security FAQ at [SupaBeast-Org/supabeast-mcp](https://github.com/SupaBeast-Org/supabeast-mcp).
