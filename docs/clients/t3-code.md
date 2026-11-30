# SupaBeast MCP for T3 Code

T3 Code supports Streamable HTTP Remote MCP servers with OAuth 2.1 + PKCE natively.

1. Open T3 Code MCP settings and add a new Remote MCP server with URL:

   ```text
   https://app.supabeast.com/mcp
   ```

2. Complete the browser OAuth sign-in flow when prompted to select your SupaBeast workspace environment.
3. Optional: install the companion `SKILL.md` into your shared agent skills folder:

   ```bash
   npx @supabeast/mcp --client codex --skill-only
   ```
