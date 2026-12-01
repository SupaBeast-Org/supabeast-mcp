import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyClientConfig,
  detectInstalledClients,
  findT3AntigravityConfigPaths,
  inspectClientConfig,
  mergeCodexTomlConfig,
  mergeJsonMcpConfig,
  resolveClientTarget,
  resolveClientTargets,
} from "../packages/mcp/src/clients.mjs";
import { DEFAULT_MCP_URL } from "../packages/mcp/src/constants.mjs";

function withTempWorkspace(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supabeast-mcp-clients-"));
  const homeDir = path.join(dir, "home");
  const cwd = path.join(dir, "repo");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  try {
    return fn({ dir, homeDir, cwd });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("resolveClientTarget builds user, project, env-override, and Windows paths", () => {
  const winEnv = {
    CODEX_HOME: "C:\\Users\\dev\\.custom-codex",
    XDG_CONFIG_HOME: "C:\\Users\\dev\\AppData\\Roaming",
  };
  const winCodex = resolveClientTarget("codex", {
    scope: "user",
    homeDir: "C:\\Users\\dev",
    cwd: "C:\\work\\app",
    env: winEnv,
    pathApi: path.win32,
  });
  assert.equal(winCodex.configPath, "C:\\Users\\dev\\.custom-codex\\config.toml");
  assert.equal(winCodex.skillPath, "C:\\Users\\dev\\.agents\\skills\\supabeast\\SKILL.md");

  const winOpencode = resolveClientTarget("opencode", {
    scope: "user",
    homeDir: "C:\\Users\\dev",
    cwd: "C:\\work\\app",
    env: winEnv,
    pathApi: path.win32,
  });
  assert.equal(
    winOpencode.configPath,
    "C:\\Users\\dev\\AppData\\Roaming\\opencode\\opencode.json",
  );

  const projClaude = resolveClientTarget("claude", {
    scope: "project",
    homeDir: "/home/dev",
    cwd: "/work/app",
    pathApi: path.posix,
  });
  assert.equal(projClaude.configPath, "/work/app/.mcp.json");
  assert.equal(projClaude.skillPath, "/work/app/.claude/skills/supabeast/SKILL.md");
  assert.deepEqual(projClaude.entry, { type: "http", url: DEFAULT_MCP_URL });

  const userGemini = resolveClientTarget("gemini", {
    scope: "user",
    homeDir: "/home/dev",
    cwd: "/work/app",
    pathApi: path.posix,
  });
  assert.equal(userGemini.configPath, "/home/dev/.gemini/settings.json");
  assert.equal(userGemini.skillPath, "/home/dev/.gemini/skills/supabeast/SKILL.md");
  assert.deepEqual(userGemini.entry, { httpUrl: DEFAULT_MCP_URL });

  const projGemini = resolveClientTarget("gemini", {
    scope: "project",
    homeDir: "/home/dev",
    cwd: "/work/app",
    pathApi: path.posix,
  });
  assert.equal(projGemini.configPath, "/work/app/.gemini/settings.json");
  assert.equal(projGemini.skillPath, "/work/app/.gemini/skills/supabeast/SKILL.md");

  const winAntigravity = resolveClientTarget("antigravity", {
    scope: "user",
    homeDir: "C:\\Users\\dev",
    cwd: "C:\\work\\app",
    pathApi: path.win32,
  });
  assert.equal(
    winAntigravity.configPath,
    "C:\\Users\\dev\\.gemini\\config\\mcp_config.json",
  );
  assert.equal(
    winAntigravity.skillPath,
    "C:\\Users\\dev\\.gemini\\config\\skills\\supabeast\\SKILL.md",
  );
  assert.deepEqual(winAntigravity.entry, { serverUrl: DEFAULT_MCP_URL });

  const projAntigravity = resolveClientTarget("antigravity", {
    scope: "project",
    homeDir: "/home/dev",
    cwd: "/work/app",
    pathApi: path.posix,
  });
  assert.equal(projAntigravity.configPath, "/work/app/.agents/mcp_config.json");
  assert.equal(projAntigravity.skillPath, "/work/app/.agents/skills/supabeast/SKILL.md");
  assert.deepEqual(projAntigravity.entry, { serverUrl: DEFAULT_MCP_URL });
});

test("mergeJsonMcpConfig merges cleanly, stays idempotent, and refuses malformed JSON", () => {
  const created = mergeJsonMcpConfig("", "mcpServers", { url: DEFAULT_MCP_URL }, false);
  assert.equal(created.ok, true);
  assert.equal(created.action, "created");
  assert.deepEqual(JSON.parse(created.content), {
    mcpServers: { supabeast: { url: DEFAULT_MCP_URL } },
  });

  const existing = JSON.stringify(
    {
      theme: "dark",
      mcpServers: { other: { url: "https://other.example/mcp" } },
    },
    null,
    2,
  );
  const updated = mergeJsonMcpConfig(
    existing,
    "mcpServers",
    { type: "http", url: DEFAULT_MCP_URL },
    true,
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.action, "updated");
  assert.deepEqual(JSON.parse(updated.content), {
    theme: "dark",
    mcpServers: {
      other: { url: "https://other.example/mcp" },
      supabeast: { type: "http", url: DEFAULT_MCP_URL },
    },
  });

  const unchanged = mergeJsonMcpConfig(
    updated.content,
    "mcpServers",
    { type: "http", url: DEFAULT_MCP_URL },
    true,
  );
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.action, "unchanged");

  const broken = mergeJsonMcpConfig("{ broken json", "mcpServers", { url: DEFAULT_MCP_URL }, true);
  assert.equal(broken.ok, false);
  assert.match(broken.reason, /could not be parsed/i);

  const nonObjectSection = mergeJsonMcpConfig(
    JSON.stringify({ mcp: [] }),
    "mcp",
    { type: "remote", url: DEFAULT_MCP_URL },
    true,
  );
  assert.equal(nonObjectSection.ok, false);
});

test("mergeCodexTomlConfig preserves comments and sibling sections across updates", () => {
  const initial = mergeCodexTomlConfig("", DEFAULT_MCP_URL, false);
  assert.equal(initial.action, "created");
  assert.equal(
    initial.content,
    `[mcp_servers.supabeast]\nurl = "${DEFAULT_MCP_URL}"\n`,
  );

  const existingToml = [
    "# Top comment",
    'model = "gpt-5"',
    "",
    "[mcp_servers.other]",
    'url = "https://other.example/mcp"',
    "",
  ].join("\n");
  const appended = mergeCodexTomlConfig(existingToml, DEFAULT_MCP_URL, true);
  assert.equal(appended.action, "updated");
  assert.match(appended.content, /^# Top comment/m);
  assert.match(appended.content, /\[mcp_servers\.other\]/);
  assert.match(
    appended.content,
    new RegExp(`\\[mcp_servers\\.supabeast\\]\\nurl = "${DEFAULT_MCP_URL}"`),
  );

  const unchanged = mergeCodexTomlConfig(appended.content, DEFAULT_MCP_URL, true);
  assert.equal(unchanged.action, "unchanged");
  assert.equal(unchanged.content, appended.content);

  const outdatedToml = [
    "[mcp_servers.supabeast]",
    "# keep inner comment",
    'url = "https://old.example/mcp" # inline note',
    "startup_timeout_sec = 30",
    "",
    "[mcp_servers.supabeast.env]",
    'FOO = "bar"',
  ].join("\r\n");
  const updated = mergeCodexTomlConfig(outdatedToml, DEFAULT_MCP_URL, true);
  assert.equal(updated.action, "updated");
  assert.ok(updated.content.includes("\r\n"));
  assert.ok(updated.content.includes(`url = "${DEFAULT_MCP_URL}" # inline note`));
  assert.ok(updated.content.includes("startup_timeout_sec = 30"));
  assert.ok(updated.content.includes("[mcp_servers.supabeast.env]"));

  const sectionWithoutUrl = "[mcp_servers.supabeast]\nstartup_timeout_sec = 20";
  const insertedUrl = mergeCodexTomlConfig(sectionWithoutUrl, DEFAULT_MCP_URL, true);
  assert.equal(insertedUrl.action, "updated");
  assert.equal(
    insertedUrl.content,
    `[mcp_servers.supabeast]\nurl = "${DEFAULT_MCP_URL}"\nstartup_timeout_sec = 20\n`,
  );
});

test("applyClientConfig and detectInstalledClients work safely on disk", () => {
  withTempWorkspace(({ homeDir, cwd }) => {
    const customCodex = path.join(homeDir, "custom-codex");
    const customXdg = path.join(homeDir, "xdg");
    mkdirSync(path.join(homeDir, ".cursor"), { recursive: true });
    mkdirSync(customCodex, { recursive: true });
    mkdirSync(path.join(customXdg, "opencode"), { recursive: true });
    writeFileSync(path.join(cwd, ".mcp.json"), "{ invalid", "utf8");

    const detected = detectInstalledClients({
      homeDir,
      cwd,
      env: { CODEX_HOME: customCodex, XDG_CONFIG_HOME: customXdg },
    });
    assert.deepEqual(detected, ["claude", "cursor", "codex", "opencode"]);

    const claudeProj = resolveClientTarget("claude", { scope: "project", homeDir, cwd });
    const errRes = applyClientConfig(claudeProj);
    assert.equal(errRes.status, "error");
    assert.equal(readFileSync(claudeProj.configPath, "utf8"), "{ invalid");

    const codexUser = resolveClientTarget("codex", {
      scope: "user",
      homeDir,
      cwd,
      env: { CODEX_HOME: customCodex, XDG_CONFIG_HOME: customXdg },
    });
    const okRes = applyClientConfig(codexUser);
    assert.equal(okRes.status, "created");
    assert.equal(inspectClientConfig(codexUser).status, "configured");
  });
});

test("detectInstalledClients isolates Gemini CLI vs Antigravity and preserves config siblings", () => {
  withTempWorkspace(({ homeDir, cwd }) => {
    // Shared workspace .agents/skills without mcp_config.json does not falsely trigger Antigravity.
    mkdirSync(path.join(cwd, ".agents", "skills"), { recursive: true });
    assert.deepEqual(detectInstalledClients({ homeDir, cwd, env: {} }), []);

    // Antigravity-only layout (~/.gemini/config) detects Antigravity without Gemini CLI.
    mkdirSync(path.join(homeDir, ".gemini", "config"), { recursive: true });
    assert.deepEqual(detectInstalledClients({ homeDir, cwd, env: {} }), ["antigravity"]);

    const agyUser = resolveClientTarget("antigravity", { scope: "user", homeDir, cwd });
    writeFileSync(
      agyUser.configPath,
      JSON.stringify({ mcpServers: { other: { command: "npx" } } }, null, 2),
      "utf8",
    );
    const agyApplied = applyClientConfig(agyUser);
    assert.equal(agyApplied.status, "updated");
    assert.equal(applyClientConfig(agyUser).status, "unchanged");
    assert.deepEqual(inspectClientConfig(agyUser), {
      status: "configured",
      configuredUrl: DEFAULT_MCP_URL,
      authMode: "oauth",
    });
    assert.deepEqual(JSON.parse(readFileSync(agyUser.configPath, "utf8")), {
      mcpServers: {
        other: { command: "npx" },
        supabeast: { serverUrl: DEFAULT_MCP_URL },
      },
    });
  });

  withTempWorkspace(({ homeDir, cwd }) => {
    // Gemini-only layout (~/.gemini/settings.json) detects Gemini CLI without Antigravity.
    const geminiUser = resolveClientTarget("gemini", { scope: "user", homeDir, cwd });
    mkdirSync(path.dirname(geminiUser.configPath), { recursive: true });
    writeFileSync(
      geminiUser.configPath,
      JSON.stringify({ theme: "Default", mcpServers: {} }, null, 2),
      "utf8",
    );
    assert.deepEqual(detectInstalledClients({ homeDir, cwd, env: {} }), ["gemini"]);

    const geminiApplied = applyClientConfig(geminiUser);
    assert.equal(geminiApplied.status, "updated");
    assert.equal(applyClientConfig(geminiUser).status, "unchanged");
    assert.deepEqual(inspectClientConfig(geminiUser), {
      status: "configured",
      configuredUrl: DEFAULT_MCP_URL,
      authMode: "oauth",
    });
    assert.deepEqual(JSON.parse(readFileSync(geminiUser.configPath, "utf8")), {
      theme: "Default",
      mcpServers: { supabeast: { httpUrl: DEFAULT_MCP_URL } },
    });

    // Adding workspace Antigravity mcp_config.json detects both without false overlap.
    mkdirSync(path.join(cwd, ".agents"), { recursive: true });
    writeFileSync(path.join(cwd, ".agents", "mcp_config.json"), "{}", "utf8");
    assert.deepEqual(detectInstalledClients({ homeDir, cwd, env: {} }), ["gemini", "antigravity"]);
  });
});

test("T3 Code Antigravity profile discovery, project-scope token guardrail, 0600 perms, and header preservation", () => {
  withTempWorkspace(({ homeDir, cwd }) => {
    const t3Root = path.join(homeDir, ".t3", "userdata");
    const profileA = path.join(t3Root, "providers", "antigravity", "hash_a");
    const profileB = path.join(t3Root, "providers", "antigravity", "hash_b");
    const unrelatedDir = path.join(t3Root, "providers", "antigravity", "ignored_dir");
    mkdirSync(path.join(profileA, "config"), { recursive: true });
    mkdirSync(path.join(profileB, "antigravity-acp"), { recursive: true });
    mkdirSync(unrelatedDir, { recursive: true });

    const discoveredPaths = findT3AntigravityConfigPaths({ homeDir, env: {} });
    assert.deepEqual(discoveredPaths, [
      path.join(profileA, "config", "mcp_config.json"),
      path.join(profileB, "config", "mcp_config.json"),
    ]);
    assert.deepEqual(detectInstalledClients({ homeDir, cwd, env: {} }), ["t3"]);

    // Hard guardrail: project scope never carries Bearer credentials even if passed.
    const projT3 = resolveClientTargets("t3", {
      scope: "project",
      homeDir,
      cwd,
      env: {},
      bearerToken: "secret_should_never_leak",
    });
    assert.equal(projT3.length, 1);
    assert.deepEqual(projT3[0].entry, { serverUrl: DEFAULT_MCP_URL });

    const projAgy = resolveClientTarget("antigravity", {
      scope: "project",
      homeDir,
      cwd,
      env: {},
      bearerToken: "secret_should_never_leak",
    });
    assert.deepEqual(projAgy.entry, { serverUrl: DEFAULT_MCP_URL });

    // User-scoped T3 targets carry Bearer headers and write mode 0600 cleanly.
    const token = "T3_SECRET_BEARER_" + "x".repeat(26);
    writeFileSync(
      discoveredPaths[0],
      JSON.stringify({ mcpServers: { linear: { serverUrl: "https://mcp.linear.app/mcp" } } }),
      "utf8",
    );
    mkdirSync(path.dirname(discoveredPaths[1]), { recursive: true });
    writeFileSync(discoveredPaths[1], "{ malformed json", "utf8");

    const targetsWithToken = resolveClientTargets("t3", {
      scope: "user",
      homeDir,
      cwd,
      env: {},
      bearerToken: token,
    });
    assert.equal(targetsWithToken.length, 2);

    const appliedFirst = applyClientConfig(targetsWithToken[0]);
    assert.equal(appliedFirst.status, "updated");
    assert.equal(appliedFirst.authMode, "bearer");
    assert.equal(JSON.stringify(appliedFirst).includes(token), false);

    if (process.platform !== "win32") {
      assert.equal(statSync(discoveredPaths[0]).mode & 0o777, 0o600);
    }

    assert.deepEqual(JSON.parse(readFileSync(discoveredPaths[0], "utf8")), {
      mcpServers: {
        linear: { serverUrl: "https://mcp.linear.app/mcp" },
        supabeast: {
          serverUrl: DEFAULT_MCP_URL,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    });

    // Malformed JSON error never exposes Authorization headers in manualEntry.
    const errSecond = applyClientConfig(targetsWithToken[1]);
    assert.equal(errSecond.status, "error");
    assert.equal(JSON.stringify(errSecond).includes(token), false);
    assert.deepEqual(errSecond.manualEntry, { serverUrl: DEFAULT_MCP_URL });

    // Inspect without token still treats Bearer-configured entry as configured and never leaks token.
    const [unauthedTarget] = resolveClientTargets("t3", { scope: "user", homeDir, cwd, env: {} });
    const inspected = inspectClientConfig(unauthedTarget);
    assert.deepEqual(inspected, {
      status: "configured",
      configuredUrl: DEFAULT_MCP_URL,
      authMode: "bearer",
    });

    // Re-applying without a new token (e.g. --local-only) preserves existing Authorization header.
    const preserved = applyClientConfig(unauthedTarget);
    assert.equal(preserved.status, "unchanged");
    assert.equal(preserved.authMode, "bearer");
    assert.equal(
      JSON.parse(readFileSync(discoveredPaths[0], "utf8")).mcpServers.supabeast.headers.Authorization,
      `Bearer ${token}`,
    );
  });
});
