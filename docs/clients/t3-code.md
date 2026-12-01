# SupaBeast MCP for T3 Code

T3 Code delegates MCP server configuration and authentication to each underlying provider harness (`claude`, `codex`, or `antigravity-acp`).

## Option 1: Automatic Setup (Recommended for T3 Code Antigravity)

Run one command in your terminal to sign in, enable Remote MCP, auto-detect your T3 Code Antigravity profile(s), mint a 30-day read-only revocable Bearer token, write `mcp_config.json`, and install the companion `~/.agents/skills/supabeast/SKILL.md`:

```bash
npx @supabeast/mcp
# or target T3 Code explicitly:
npx @supabeast/mcp --client t3
```

T3 Code stores its isolated Antigravity MCP config at `~/.t3/userdata/providers/antigravity/<profile>/config/mcp_config.json` (rather than `~/.gemini/config/mcp_config.json`). Because headless ACP sessions have no interactive browser OAuth button, `npx @supabeast/mcp` provisions a 30-day `findings:read` Bearer token automatically and writes the config with `0600` file permissions.

If you run T3 Code with Claude Code or Codex providers instead, run `npx @supabeast/mcp --client claude` or `npx @supabeast/mcp --client codex` so those providers use their native OAuth flows.

## Option 2: Manual Bearer Token Setup

If you prefer manual configuration without `npx @supabeast/mcp`:

1. Open [SupaBeast Connections](https://app.supabeast.com/connections) and click **Generate connection token (T3 Code & headless agents)** to mint a 30-day read-only Bearer token.
2. Add `supabeast` under `mcpServers` in `~/.t3/userdata/providers/antigravity/<profile>/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "supabeast": {
      "serverUrl": "https://app.supabeast.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_CONNECTION_TOKEN"
      }
    }
  }
}
```

3. Install the companion `SKILL.md` into your shared agent skills folder:

```bash
npx @supabeast/mcp --client t3 --skill-only
```

4. Start a new thread in T3 Code and ask: `List my top production hotspots with SupaBeast`. Revoke any issued connection token anytime on [Connections](https://app.supabeast.com/connections).
