# SupaBeast MCP for Google Antigravity

## Option 1: One-Command Setup + Auto-Authentication (Recommended)

```bash
npx @supabeast/mcp --client antigravity
```

This signs in via browser PKCE, enables Remote MCP on your connected Supabase environment, mints a 30-day read-only revocable Bearer token, writes `mcpServers.supabeast` (`serverUrl` + `headers.Authorization` with `0600` permissions) into `~/.gemini/config/mcp_config.json`, and installs `~/.gemini/config/skills/supabeast/SKILL.md`.

With `--scope project`, it writes `./.agents/mcp_config.json` without credentials (`serverUrl` only) and `./.agents/skills/supabeast/SKILL.md`.

## Option 2: Manual `mcp_config.json` (Antigravity App / IDE OAuth or Connection Token)

Add to `~/.gemini/config/mcp_config.json` (or `./.agents/mcp_config.json`):

```json
{
  "mcpServers": {
    "supabeast": {
      "serverUrl": "https://app.supabeast.com/mcp"
    }
  }
}
```

Then either:
- **Antigravity App / IDE:** Open **Customizations → Installed → MCP Servers → Authenticate** next to `supabeast`, complete browser OAuth, and paste the authorization code.
- **Antigravity CLI (`agy`) or T3 Code (`antigravity-acp`):** Generate a 30-day read-only token on [SupaBeast Connections](https://app.supabeast.com/connections) and add `"headers": { "Authorization": "Bearer YOUR_CONNECTION_TOKEN" }` to your user-scoped `mcp_config.json`.
