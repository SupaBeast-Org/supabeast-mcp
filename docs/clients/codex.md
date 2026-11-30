# SupaBeast MCP for Codex CLI

## Option 1: One-Command CLI + Skill Install

```bash
npx @supabeast/mcp --client codex
```

This adds `[mcp_servers.supabeast]` to `$CODEX_HOME/config.toml` (`~/.codex/config.toml` by default, or `.codex/config.toml` with `--scope project`) and installs `~/.agents/skills/supabeast/SKILL.md`.

## Option 2: Native Codex CLI Command

```bash
codex mcp add supabeast --url https://app.supabeast.com/mcp
```

## TOML Snippet (`~/.codex/config.toml`)

```toml
[mcp_servers.supabeast]
url = "https://app.supabeast.com/mcp"
```
