# SupaBeast MCP for Cursor

## Option 1: 1-Click Install

[Install SupaBeast MCP in Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=supabeast&config=eyJ1cmwiOiJodHRwczovL2FwcC5zdXBhYmVhc3QuY29tL21jcCJ9)

## Option 2: CLI + Companion Skill

```bash
npx @supabeast/mcp --client cursor
```

This merges `supabeast` into `~/.cursor/mcp.json` (or `.cursor/mcp.json` with `--scope project`) and installs `~/.cursor/skills/supabeast/SKILL.md`.

## Option 3: Manual `.cursor/mcp.json`

```json
{
  "mcpServers": {
    "supabeast": {
      "url": "https://app.supabeast.com/mcp"
    }
  }
}
```
