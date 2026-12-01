import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseCliArgs, runCli } from "../packages/mcp/src/index.mjs";
import { DEFAULT_MCP_URL, PACKAGE_VERSION } from "../packages/mcp/src/constants.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const mcpBin = path.join(repoRoot, "packages", "mcp", "bin", "cli.mjs");
const wrapperBin = path.join(repoRoot, "packages", "cli", "bin", "cli.mjs");

function makeCaptureStream() {
  let buf = "";
  return {
    stream: {
      write(chunk) {
        buf += String(chunk);
        return true;
      },
    },
    text: () => buf,
  };
}

async function withTempWorkspace(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supabeast-mcp-cli-"));
  const homeDir = path.join(dir, "home");
  const cwd = path.join(dir, "repo");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  try {
    return await fn({ dir, homeDir, cwd });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("parseCliArgs parses flags and rejects invalid options", () => {
  const parsed = parseCliArgs([
    "init",
    "--client",
    "claude,cursor",
    "--scope=project",
    "--dry-run",
    "--json",
  ]);
  assert.equal(parsed.command, "init");
  assert.deepEqual([...parsed.clients], ["claude", "cursor"]);
  assert.equal(parsed.scope, "project");
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.json, true);

  const localUrl = parseCliArgs(["--url", "http://localhost:8787/mcp"]);
  assert.equal(localUrl.url, "http://localhost:8787/mcp");

  assert.throws(() => parseCliArgs(["--skill-only", "--mcp-only"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--client", "unknown"]), /Unknown client/);
  assert.throws(() => parseCliArgs(["--scope", "global"]), /--scope must be/);
  assert.throws(() => parseCliArgs(["--url", "http://example.com/mcp"]), /https:\/\//);
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown option/);
});

test("runCli configures all clients, deduplicates shared skills, and honors dry-run/skill-only", async () => {
  await withTempWorkspace(async ({ homeDir, cwd }) => {
    const dryOut = makeCaptureStream();
    const dryErr = makeCaptureStream();
    const dryCode = await runCli(["--client", "all", "--dry-run", "--json"], {
      homeDir,
      cwd,
      env: {},
      stdout: dryOut.stream,
      stderr: dryErr.stream,
    });
    assert.equal(dryCode, 0, dryErr.text());
    const dryJson = JSON.parse(dryOut.text());
    assert.equal(dryJson.configs.length, 6);
    assert.equal(dryJson.skills.length, 5);
    assert.ok(dryJson.configs.every((c) => c.status === "would_created"));
    assert.equal(existsSync(path.join(homeDir, ".claude.json")), false);

    const googleOut = makeCaptureStream();
    const googleErr = makeCaptureStream();
    const googleCode = await runCli(["--client", "gemini-cli,agy", "--json"], {
      homeDir,
      cwd,
      env: {},
      stdout: googleOut.stream,
      stderr: googleErr.stream,
    });
    assert.equal(googleCode, 0, googleErr.text());
    const googlePayload = JSON.parse(googleOut.text());
    assert.deepEqual(googlePayload.targets, ["gemini", "antigravity"]);
    assert.equal(googlePayload.configs.length, 2);
    assert.equal(googlePayload.skills.length, 2);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(homeDir, ".gemini", "settings.json"), "utf8")),
      { mcpServers: { supabeast: { httpUrl: DEFAULT_MCP_URL } } },
    );
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8")),
      { mcpServers: { supabeast: { serverUrl: DEFAULT_MCP_URL } } },
    );
    assert.equal(
      existsSync(path.join(homeDir, ".gemini", "skills", "supabeast", "SKILL.md")),
      true,
    );
    assert.equal(
      existsSync(path.join(homeDir, ".gemini", "config", "skills", "supabeast", "SKILL.md")),
      true,
    );

    const out = makeCaptureStream();
    const err = makeCaptureStream();
    const code = await runCli(["--client", "codex,opencode", "--json"], {
      homeDir,
      cwd,
      env: {},
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(code, 0, err.text());
    const payload = JSON.parse(out.text());
    assert.equal(payload.configs.length, 2);
    assert.equal(payload.skills.length, 1);
    assert.equal(payload.skills[0].status, "created");

    const codexToml = readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    assert.match(codexToml, new RegExp(`url = "${DEFAULT_MCP_URL}"`));
    const opencodeJson = JSON.parse(
      readFileSync(path.join(homeDir, ".config", "opencode", "opencode.json"), "utf8"),
    );
    assert.deepEqual(opencodeJson, {
      mcp: { supabeast: { type: "remote", url: DEFAULT_MCP_URL } },
    });

    const skillOut = makeCaptureStream();
    const skillCode = await runCli(
      ["--client", "cursor", "--scope", "project", "--skill-only"],
      { homeDir, cwd, env: {}, stdout: skillOut.stream, stderr: makeCaptureStream().stream },
    );
    assert.equal(skillCode, 0);
    assert.equal(existsSync(path.join(cwd, ".cursor", "mcp.json")), false);
    assert.equal(
      existsSync(path.join(cwd, ".cursor", "skills", "supabeast", "SKILL.md")),
      true,
    );
  });
});

test("runCli falls back cleanly when no clients are detected and protects corrupt JSON", async () => {
  await withTempWorkspace(async ({ homeDir, cwd }) => {
    const out = makeCaptureStream();
    const code = await runCli([], {
      homeDir,
      cwd,
      env: {},
      stdout: out.stream,
      stderr: makeCaptureStream().stream,
    });
    assert.equal(code, 0);
    assert.match(
      out.text(),
      /No installed Claude Code, Cursor, Codex CLI, Gemini CLI, Antigravity, T3 Code, or OpenCode/,
    );
    assert.match(out.text(), /Gemini CLI:\s+gemini mcp add --transport http supabeast/);
    assert.match(out.text(), /cursor:\/\/anysphere\.cursor-deeplink/);
    assert.match(out.text(), /T3 Code URL: https:\/\/app\.supabeast\.com\/mcp/);
    assert.equal(
      existsSync(path.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md")),
      true,
    );

    writeFileSync(path.join(homeDir, ".claude.json"), "{ not-valid-json", "utf8");
    const badOut = makeCaptureStream();
    const badCode = await runCli(["--client", "claude", "--mcp-only"], {
      homeDir,
      cwd,
      env: {},
      stdout: badOut.stream,
      stderr: makeCaptureStream().stream,
    });
    assert.equal(badCode, 1);
    assert.match(badOut.text(), /left unchanged/);
    assert.equal(readFileSync(path.join(homeDir, ".claude.json"), "utf8"), "{ not-valid-json");
  });
});

test("both npm binary entrypoints execute cleanly via node subprocess", async () => {
  await withTempWorkspace(({ homeDir, cwd }) => {
    for (const binPath of [mcpBin, wrapperBin]) {
      const ver = spawnSync(process.execPath, [binPath, "--version"], {
        cwd,
        env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir },
        encoding: "utf8",
      });
      assert.equal(ver.status, 0, ver.stderr);
      assert.equal(ver.stdout.trim(), PACKAGE_VERSION);
    }

    const dry = spawnSync(
      process.execPath,
      [wrapperBin, "init", "--client", "all", "--dry-run", "--json"],
      {
        cwd,
        env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir },
        encoding: "utf8",
      },
    );
    assert.equal(dry.status, 0, dry.stderr);
    const parsed = JSON.parse(dry.stdout);
    assert.deepEqual(parsed.targets, [
      "claude",
      "cursor",
      "codex",
      "gemini",
      "antigravity",
      "t3",
      "opencode",
    ]);
  });
});

test("runCli handles explicit --client t3 cleanly with missing and multi-profile T3 setups", async () => {
  await withTempWorkspace(async ({ homeDir, cwd }) => {
    const missingOut = makeCaptureStream();
    const missingCode = await runCli(["--client", "t3", "--json"], {
      homeDir,
      cwd,
      env: {},
      stdout: missingOut.stream,
      stderr: makeCaptureStream().stream,
    });
    assert.equal(missingCode, 0);
    const missingPayload = JSON.parse(missingOut.text());
    assert.deepEqual(missingPayload.targets, ["t3"]);
    assert.equal(missingPayload.configs[0].status, "skipped");
    assert.equal(
      existsSync(path.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md")),
      true,
    );

    const profileA = path.join(homeDir, ".t3", "userdata", "providers", "antigravity", "p1", "config");
    const profileB = path.join(
      homeDir,
      ".t3",
      "userdata",
      "providers",
      "antigravity",
      "p2",
      "antigravity-acp",
    );
    mkdirSync(profileA, { recursive: true });
    mkdirSync(profileB, { recursive: true });

    const out = makeCaptureStream();
    const code = await runCli(["--client", "t3-code"], {
      homeDir,
      cwd,
      env: {},
      stdout: out.stream,
      stderr: makeCaptureStream().stream,
    });
    assert.equal(code, 0);
    assert.match(out.text(), /without --local-only.*Bearer token|30-day Bearer token/);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(profileA, "mcp_config.json"), "utf8")),
      { mcpServers: { supabeast: { serverUrl: DEFAULT_MCP_URL } } },
    );
    assert.deepEqual(
      JSON.parse(
        readFileSync(
          path.join(homeDir, ".t3", "userdata", "providers", "antigravity", "p2", "config", "mcp_config.json"),
          "utf8",
        ),
      ),
      { mcpServers: { supabeast: { serverUrl: DEFAULT_MCP_URL } } },
    );
  });
});
