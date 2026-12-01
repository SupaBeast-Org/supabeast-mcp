import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { probeRemoteMcp } from "../packages/mcp/src/check.mjs";
import { runCli } from "../packages/mcp/src/index.mjs";

function makeStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
        return true;
      },
    },
    text: () => out,
  };
}

function healthyFetch() {
  return async (url) => {
    const target = String(url);
    if (target.endsWith("/.well-known/oauth-protected-resource/mcp")) {
      return Response.json({
        resource: "https://app.supabeast.com/mcp",
        authorization_servers: ["https://app.supabeast.com"],
      });
    }
    if (target.endsWith("/.well-known/oauth-authorization-server")) {
      return Response.json({
        authorization_endpoint: "https://app.supabeast.com/mcp/oauth/authorize",
        token_endpoint: "https://app.supabeast.com/mcp/oauth/token",
        registration_endpoint: "https://app.supabeast.com/mcp/oauth/register",
      });
    }
    if (target.endsWith("/mcp")) {
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate":
            'Bearer resource_metadata="https://app.supabeast.com/.well-known/oauth-protected-resource/mcp", scope="findings:read"',
        },
      });
    }
    return new Response("Not found", { status: 404 });
  };
}

test("probeRemoteMcp validates OAuth discovery and challenge responses", async () => {
  const okRes = await probeRemoteMcp({ fetchImpl: healthyFetch() });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.checks.length, 3);
  assert.ok(okRes.checks.every((c) => c.ok));

  const missingHeaderFetch = async (url) => {
    const res = await healthyFetch()(url);
    if (String(url).endsWith("/mcp")) return new Response(null, { status: 401 });
    return res;
  };
  const badChallenge = await probeRemoteMcp({ fetchImpl: missingHeaderFetch });
  assert.equal(badChallenge.ok, false);
  assert.equal(badChallenge.checks[2].ok, false);

  const failingFetch = async () => {
    throw Error("connect ECONNREFUSED");
  };
  const networkDown = await probeRemoteMcp({ fetchImpl: failingFetch });
  assert.equal(networkDown.ok, false);
  assert.match(networkDown.checks[0].detail, /ECONNREFUSED/);
});

test("runCli check subcommand reports remote health and local installation status", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supabeast-mcp-check-"));
  const homeDir = path.join(dir, "home");
  const cwd = path.join(dir, "repo");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  try {
    await runCli(["--client", "claude,gemini,antigravity"], {
      homeDir,
      cwd,
      env: {},
      stdout: makeStream().stream,
      stderr: makeStream().stream,
    });

    const out = makeStream();
    const code = await runCli(["check", "--json"], {
      homeDir,
      cwd,
      env: {},
      stdout: out.stream,
      stderr: makeStream().stream,
      fetchImpl: healthyFetch(),
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out.text());
    assert.equal(parsed.remote.ok, true);
    for (const id of ["claude", "gemini", "antigravity"]) {
      const clientUser = parsed.local.clients.find(
        (c) => c.clientId === id && c.scope === "user",
      );
      assert.equal(clientUser.configStatus, "configured");
      assert.equal(
        clientUser.configuredUrl,
        "https://app.supabeast.com/mcp",
        `Expected configuredUrl for ${id}`,
      );
      assert.equal(clientUser.skillInstalled, true);
    }

    const failCode = await runCli(["--check"], {
      homeDir,
      cwd,
      env: {},
      stdout: makeStream().stream,
      stderr: makeStream().stream,
      fetchImpl: async () => new Response("error", { status: 503 }),
    });
    assert.equal(failCode, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
