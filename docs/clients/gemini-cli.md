# SupaBeast MCP for Gemini CLI

## Option 1: One-Command CLI + Skill Install

```bash
npx @supabeast/mcp --client gemini
```

This merges `mcpServers.supabeast` (`httpUrl`) into `~/.gemini/settings.json` (or `./.gemini/settings.json` with `--scope project`) and installs `~/.gemini/skills/supabeast/SKILL.md`.

## Option 2: Manual `gemini mcp add` or `settings.json`

```bash
gemini mcp add --transport http supabeast https://app.supabeast.com/mcp
```

Or add directly under `mcpServers` in `settings.json`:

```json
{
  "mcpServers": {
    "supabeast": {
      "httpUrl": "https://app.supabeast.com/mcp"
    }
  }
}
```
