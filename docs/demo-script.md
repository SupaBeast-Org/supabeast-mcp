# 45-Second Demo Recording Script

Use this storyboard to capture a clean terminal/editor demo for MCP directory listings (`manifests/`).

## Pre-Recording Checklist

- Connect a demo Supabase project (non-sensitive fixture schema) at `https://app.supabeast.com`.
- Prepare a clean terminal window (`120x32`, readable font size) inside the demo app repository.
- Confirm `npx @supabeast/mcp --check` reports all checks passing beforehand.

## Shot-by-Shot Storyboard (0:00–0:45)

1. **0:00–0:10 — Install in one command**
   ```bash
   npx @supabeast/mcp --client claude
   ```
   Show automatic config + `SKILL.md` installation and zero API key prompts.
2. **0:10–0:25 — Live hotspot diagnosis inside the coding agent**
   Prompt: *"List my top production hotspots with SupaBeast, trace any hot RPCs, and check generic plans."*
   Highlight:
   - Exact detected PostgreSQL `major.minor` version
   - Read-only `inspect_table_context` / `trace_rpc` / `explain_query` output (generic plan only, zero rows)
3. **0:25–0:35 — Local repo fix correlated with production evidence**
   Show the agent locating the matching migration/query in the open repo and adding a targeted `CREATE INDEX CONCURRENTLY` or query fix.
4. **0:35–0:45 — Verify an automatically detected rollout**
   Use `list_improvements` to show a previously deployed change that SupaBeast detected automatically and has finished measuring. Open its `deployment_event_id` with `get_before_after`, show the matched before/after latency and observed speedup, then highlight the shareable `speed_receipt_url`. Mention that `record_deployment` is an optional manual override.

## Recording Tips

- Terminal capture: `asciinema rec supabeast-demo.cast` or macOS quick screen capture cropped tightly to terminal + editor.
- Never show real customer secrets, project refs, or private SupaBeast backend tabs on screen.
