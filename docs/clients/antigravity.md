# SupaBeast MCP for Google Antigravity

## Option 1: One-Command CLI + Skill Install

```bash
npx @supabeast/mcp --client antigravity
```

This merges `mcpServers.supabeast` (`serverUrl`) into `~/.gemini/config/mcp_config.json` (or `./.agents/mcp_config.json` with `--scope project`) and installs `~/.gemini/config/skills/supabeast/SKILL.md` (or `./.agents/skills/supabeast/SKILL.md` with `--scope project`).

## Option 2: Manual `mcp_config.json`

```json
{
  "mcpServers": {
    "supabeast": {
      "serverUrl": "https://app.supabeast.com/mcp"
    }
  }
}
```
