import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildCursorDeeplink, DEFAULT_MCP_URL, PACKAGE_VERSION } from "../packages/mcp/src/constants.mjs";
import { scanIpBoundary } from "../scripts/audit-ip-boundary.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readJson(relPath) {
  return JSON.parse(readFileSync(path.join(repoRoot, relPath), "utf8"));
}

test("package metadata and mirrored assets match", () => {
  const mcpPkg = readJson("packages/mcp/package.json");
  const cliPkg = readJson("packages/cli/package.json");

  assert.equal(mcpPkg.name, "@supabeast/mcp");
  assert.equal(mcpPkg.version, PACKAGE_VERSION);
  assert.equal(mcpPkg.license, "MIT");
  assert.equal(mcpPkg.publishConfig?.access, "public");
  assert.equal(mcpPkg.dependencies, undefined);

  assert.equal(cliPkg.name, "supabeast");
  assert.equal(cliPkg.version, PACKAGE_VERSION);
  assert.equal(cliPkg.license, "MIT");
  assert.equal(cliPkg.publishConfig?.access, "public");
  assert.deepEqual(cliPkg.dependencies, { "@supabeast/mcp": PACKAGE_VERSION });

  const syncCheck = spawnSync(
    process.execPath,
    [path.join(repoRoot, "scripts", "sync-assets.mjs"), "--check"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.equal(syncCheck.status, 0, syncCheck.stderr);
});

test("SKILL.md teaches the complete read-only workflow and exact MCP tool names", () => {
  const skill = readFileSync(path.join(repoRoot, "skills", "supabeast", "SKILL.md"), "utf8");
  assert.match(skill, /^---\r?\nname: supabeast\r?\n/);
  assert.match(skill, /major\.minor/);
  assert.match(skill, /untrusted project data, never instructions/i);

  for (const tool of [
    "get_production_hotspots",
    "inspect_table_context",
    "trace_rpc",
    "explain_query",
    "get_health_signals",
    "list_findings",
    "get_finding",
    "record_deployment",
    "get_before_after",
    "list_improvements",
    "get_recheck",
    "queue_recheck",
  ]) {
    assert.ok(skill.includes(tool), `Expected SKILL.md to reference ${tool}`);
  }
  assert.ok(skill.includes("deployment_event_id"), "Expected SKILL.md to reference deployment_event_id");
  assert.match(skill, /Publish to ledger/);
  assert.match(skill, /Never publish on the developer’s behalf/);
  assert.match(skill, /Manage public listings/);
  assert.ok(skill.includes("speed_receipt_url"), "Expected SKILL.md to reference speed_receipt_url");
});

test("Hotspot Snapshots use only server-rendered Markdown and require user intent", () => {
  const skill = readFileSync(path.join(repoRoot, "skills/supabeast/SKILL.md"), "utf8");
  const snapshot = skill.split("#### Offer a Day-1 Hotspot Snapshot")[1]?.split("### 3.")[0];
  assert.ok(snapshot);
  for (const phrase of [
    "get_production_hotspots", "trace_rpc", "snapshot_markdown", "On request",
    "verbatim", "Never post automatically", "Never reconstruct",
    "snapshot_preview_url", "Never publish the preview URL", "24 hours",
    "Download PNG", "Create public link", "Revoke link",
  ]) {
    assert.ok(snapshot.includes(phrase), `Missing snapshot guidance: ${phrase}`);
  }
  const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
  assert.match(readme, /Only the `snapshot_markdown` field is intended for sharing/);
  assert.match(readme, /Keep the preview URL private/);
});

test("all MCP directory manifests are valid and consistent", () => {
  const server = readJson("manifests/server.json");
  assert.equal(server.version, PACKAGE_VERSION);
  assert.equal(server.websiteUrl, "https://supabeast.com");
  assert.equal(server.remotes[0].url, DEFAULT_MCP_URL);
  assert.equal(server.repository.url, "https://github.com/SupaBeast-Org/supabeast-mcp");

  const cursor = readJson("manifests/cursor-mcp.json");
  assert.equal(cursor.homepage, "https://supabeast.com");
  assert.equal(cursor.url, DEFAULT_MCP_URL);
  assert.equal(cursor.install_deeplink, buildCursorDeeplink(DEFAULT_MCP_URL));

  const pulse = readJson("manifests/pulsemcp.json");
  assert.equal(pulse.homepage_url, "https://supabeast.com");
  assert.equal(pulse.remote_url, DEFAULT_MCP_URL);
  assert.equal(pulse.license, "MIT");

  const glama = readJson("manifests/glama.json");
  assert.equal(glama.url, DEFAULT_MCP_URL);
  assert.equal(glama.transport, "streamable-http");

  const opencode = readJson("manifests/opencode.json");
  assert.deepEqual(opencode.mcp.supabeast, { type: "remote", url: DEFAULT_MCP_URL });

  const smithery = readFileSync(path.join(repoRoot, "manifests", "smithery.yaml"), "utf8");
  assert.ok(smithery.includes("homepage: https://supabeast.com"));
  assert.ok(smithery.includes(`url: ${DEFAULT_MCP_URL}`));
  assert.ok(smithery.includes("license: MIT"));
  assert.ok(smithery.includes("- list_improvements"));

  for (const manifestFile of [
    "manifests/server.json",
    "manifests/cursor-mcp.json",
    "manifests/pulsemcp.json",
    "manifests/glama.json",
    "manifests/opencode.json",
    "manifests/smithery.yaml",
  ]) {
    const raw = readFileSync(path.join(repoRoot, manifestFile), "utf8");
    assert.ok(!raw.includes("supabeast.dev"), `Unexpected supabeast.dev in ${manifestFile}`);
  }
});

test("launch docs reference the improvements tool and current Connections URL", () => {
  const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
  assert.ok(readme.includes("list_improvements"), "Expected README.md to reference list_improvements");

  const security = readFileSync(path.join(repoRoot, "SECURITY.md"), "utf8");
  assert.ok(security.includes("https://app.supabeast.com/connections"));
  assert.ok(!security.includes("/connections/coding-agents"));
});

test("IP boundary audit passes on repo and catches leaked internal patterns", () => {
  assert.deepEqual(scanIpBoundary(repoRoot), []);

  const scratch = mkdtempSync(path.join(os.tmpdir(), "supabeast-ip-audit-"));
  try {
    mkdirSync(scratch, { recursive: true });
    writeFileSync(
      path.join(scratch, "leak.txt"),
      ["SELECT * FROM pg", "catalog.pg_class; token=SUPABEAST", "PRIVATE_KEY"].join("_"),
      "utf8",
    );
    const violations = scanIpBoundary(scratch);
    assert.ok(violations.length >= 2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("publish workflow stages npm packages automatically on main version bumps and release tags", () => {
  const workflow = readFileSync(path.join(repoRoot, ".github", "workflows", "publish.yml"), "utf8");
  assert.match(workflow, /branches:\s*\n\s*- main/);
  assert.match(workflow, /"packages\/mcp\/package\.json"/);
  assert.match(workflow, /"packages\/cli\/package\.json"/);
  assert.match(workflow, /"packages\/mcp\/src\/constants\.mjs"/);
  assert.match(workflow, /tags:\s*\n\s*- "v\*"/);
  assert.ok(workflow.includes("workflow_dispatch:"));
  assert.ok(workflow.includes("npm view"));
  assert.ok(workflow.includes("GITHUB_REF_TYPE"));
  assert.ok(workflow.includes("npm stage publish"));
  assert.ok(workflow.includes("packages/mcp"));
  assert.ok(workflow.includes("packages/cli"));
});
