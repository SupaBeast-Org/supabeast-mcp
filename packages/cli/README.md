# supabeast

One-command CLI wrapper for [`@supabeast/mcp`](https://www.npmjs.com/package/@supabeast/mcp) to sign in to SupaBeast (press Enter to open your default browser or copy/paste the portable link into any local or remote browser), connect your Supabase project, optionally link GitHub, enable the free, read-only **SupaBeast Remote MCP** (`https://app.supabeast.com/mcp`), configure Claude Code, Cursor, Codex CLI, Gemini CLI, Antigravity, T3 Code, and OpenCode (including 30-day Bearer tokens for T3 Code / Antigravity), and install the companion `SKILL.md` workflow.

## Quick Start

```bash
npx supabeast init
```

Useful commands:

```bash
npx supabeast login              # Sign in via browser PKCE
npx supabeast connect supabase   # Connect a Supabase project + enable Remote MCP
npx supabeast connect github     # Link a GitHub repo for code/migration analysis
npx supabeast status             # Show signed-in workspace, Supabase & MCP state
npx supabeast --local-only       # Configure local MCP clients + SKILL.md only
npx supabeast --check            # Verify Remote MCP endpoint & local configs
npx supabeast logout             # Revoke and remove local CLI credentials
```

See the full documentation and Read-Only Security FAQ at [SupaBeast-Org/supabeast-mcp](https://github.com/SupaBeast-Org/supabeast-mcp).
