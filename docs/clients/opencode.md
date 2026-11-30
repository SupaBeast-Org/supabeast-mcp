# SupaBeast MCP for OpenCode

## Option 1: One-Command CLI + Skill Install

```bash
npx @supabeast/mcp --client opencode
```

This merges `mcp.supabeast` into `~/.config/opencode/opencode.json` (respecting `$XDG_CONFIG_HOME`, or `./opencode.json` with `--scope project`) and installs `~/.agents/skills/supabeast/SKILL.md`.

## Option 2: Manual `opencode.json`

```json
{
  "mcp": {
    "supabeast": {
      "type": "remote",
      "url": "https://app.supabeast.com/mcp"
    }
  }
}
```
