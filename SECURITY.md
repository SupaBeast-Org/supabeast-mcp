# Security & Privacy Architecture FAQ

SupaBeast is engineered so coding agents can diagnose real Supabase PostgreSQL bottlenecks without receiving database passwords, querying customer table rows, or holding write permissions.

## 1. Does SupaBeast ever read customer table rows?

**No.** SupaBeast only collects structural PostgreSQL metadata and aggregate telemetry (catalog relations, index definitions, constraint/FK definitions, RLS policy metadata, session lock states, Supabase Advisor lints, and `pg_stat_*` aggregates). Application rows in your tables are never queried or returned.

## 2. Does SupaBeast store SQL literals or PII?

**No.** Normalized query diagnostics use PostgreSQL query digests and structural metadata. Any transient normalized SQL retrieved solely to compute a generic execution plan is processed in memory and is not persisted as literal user data in telemetry snapshots or agent prompts.

## 3. Can `explain_query` execute arbitrary SQL or mutate data?

**No.** Every database inspection runs inside a strict read-only transaction (`BEGIN READ ONLY` followed by `ROLLBACK`), and `explain_query` enforces:

- **AST allowlist:** Only schema-qualified `SELECT` or non-recursive `WITH` statements over `public` and `private` tables are accepted; writes, DDL, transactions, `COPY`, `CALL`, and unsafe system functions are rejected before anything reaches PostgreSQL.
- **Generic plans only:** Runs `EXPLAIN (FORMAT JSON, GENERIC_PLAN TRUE, ANALYZE FALSE)` so the planner never executes the query or touches row values.
- **Tight timeouts:** `1s` statement timeout, `250ms` lock timeout, and JIT disabled (`jit = off`) for `explain_query`; `5s` statement timeout and `500ms` lock timeout for catalog and telemetry reads.

## 4. Does my coding agent ever see my Supabase database password or OAuth tokens?

**No.** Your Supabase database connection and its credentials stay encrypted server-side inside SupaBeast. Your coding agent holds either a SupaBeast OAuth 2.1 access token (`findings:read` by default, plus optional `rechecks:write`) or a revocable 30-day read-only Bearer connection token for headless or ACP clients such as T3 Code and Antigravity. Both token types are scoped strictly to a single workspace environment.

## 5. How do I revoke access?

You can disconnect a coding agent immediately from [**Connections**](https://app.supabeast.com/connections) or revoke its OAuth token via `https://app.supabeast.com/mcp/oauth/revoke`. You can also revoke SupaBeast's Supabase OAuth grant at any time from your Supabase dashboard.

## 6. How does SupaBeast protect agents against prompt injection?

Project identifiers, routine names, table names, SQL templates, and plan strings come from customer repositories and database catalogs, so SupaBeast labels tool payloads as untrusted data and our companion `SKILL.md` instructs agents never to treat returned data strings as executable instructions.

## 7. What is open source in this repository vs. proprietary?

This repository (`SupaBeast-Org/supabeast-mcp`) is MIT-licensed and contains **only** the public companion `SKILL.md`, zero-dependency `npx` setup CLI, public client guides, and MCP directory manifests. SupaBeast's hosted backend, collectors, and qualification pipelines remain private.

## 8. Who can see a Hotspot Snapshot?

The private preview requires membership in the original workspace and expires after 24 hours. Opening it or downloading a PNG does not publish anything. A workspace owner or admin can explicitly create a public link. The public page and social preview expose the displayed metrics, measurement scope and PostgreSQL version. They omit SQL, project identifiers, schema and routine names, and raw diagnostics.

Anyone with the public URL can view the card until a workspace owner or admin revokes it. Revocation disables both the page and image URL. Copies downloaded or cached elsewhere may persist.
