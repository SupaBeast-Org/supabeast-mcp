# SupaBeast MCP for Claude Code

## Option 1: One-Command CLI + Skill Install

```bash
npx @supabeast/mcp --client claude
```

This configures SupaBeast in `~/.claude.json` (or `.mcp.json` with `--scope project`) and installs `~/.claude/skills/supabeast/SKILL.md`.

## Option 2: Native Claude Code Command

```bash
claude mcp add --transport http supabeast https://app.supabeast.com/mcp
```

## Authorize & Verify

1. Open Claude Code and authenticate when prompted via OAuth in your browser.
2. Ask Claude: `"List my top production hotspots with SupaBeast"`.
3. Optionally verify endpoint health anytime with `npx @supabeast/mcp --check`.
