import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  clearCredential,
  loadCredential,
  resolveCredentialsPath,
  saveCredential,
} from "../packages/mcp/src/credentials.mjs";
import { runBrowserFlow } from "../packages/mcp/src/api.mjs";
import { isHeadlessOrRemote } from "../packages/mcp/src/browser.mjs";
import {
  DEFAULT_MCP_URL,
  parseCliArgs,
  resolveAppOrigin,
  runCli,
} from "../packages/mcp/src/index.mjs";
import { detectLocalProject, parseGitHubRemote } from "../packages/mcp/src/local-project.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function captureStreams() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  stdout.on("data", (chunk) => {
    out += chunk.toString("utf8");
  });
  stderr.on("data", (chunk) => {
    err += chunk.toString("utf8");
  });
  return {
    stdout,
    stderr,
    getOut: () => out,
    getErr: () => err,
  };
}

function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

function createMockCloudServer() {
  const state = {
    flows: new Map(),
    tokens: new Map(),
    revokedTokens: [],
    enableMcpCalls: [],
    mcpTokenCalls: [],
    mintedMcpTokens: [],
    githubStartCalls: 0,
    githubSelectCalls: [],
    supabaseSelectCalls: [],
    connectedProject: null,
    environments: [],
    pollIntervalMs: 10,
  };

  let flowCounter = 0;
  let mcpTokenCounter = 0;

  async function readJson(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? JSON.parse(text) : {};
  }

  function sendJson(res, status, payload) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
  }

  function requireAuth(req, res) {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const session = state.tokens.get(token);
    if (!session) {
      sendJson(res, 401, { error: "CLI session expired or revoked." });
      return null;
    }
    return { token, session };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host}`);
      const pathname = reqUrl.pathname;

      if (req.method === "GET" && pathname === "/mock-approve") {
        const flowId = reqUrl.searchParams.get("flow_id") ?? "";
        const flow = state.flows.get(flowId);
        if (!flow) {
          sendJson(res, 404, { error: "Unknown flow" });
          return;
        }
        flow.ready = true;
        if (flow.redirectUri && flow.state) {
          const target = new URL(flow.redirectUri);
          target.searchParams.set("status", "ok");
          target.searchParams.set("flow", flowId);
          target.searchParams.set("state", flow.state);
          res.writeHead(302, { Location: target.toString() });
          res.end();
          return;
        }
        sendJson(res, 200, { ok: true, flow_id: flowId });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/auth/start") {
        const body = await readJson(req);
        const flowId = `flow_login_${++flowCounter}`;
        state.flows.set(flowId, {
          kind: "login",
          challenge: body.challenge,
          redirectUri: body.redirect_uri ?? null,
          state: body.state ?? null,
          ready: false,
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 201, {
          flow_id: flowId,
          auth_url: `${base}/mock-approve?flow_id=${flowId}`,
          expires_in: 600,
          poll_interval_ms: state.pollIntervalMs,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/auth/poll") {
        const body = await readJson(req);
        if (typeof state.onAuthPoll === "function") {
          const custom = state.onAuthPoll(res, body);
          if (custom) return;
        }
        const flow = state.flows.get(body.flow_id);
        if (!flow || flow.kind !== "login") {
          sendJson(res, 404, { status: "expired", error: "Expired" });
          return;
        }
        if (pkceChallenge(body.code_verifier) !== flow.challenge) {
          sendJson(res, 403, { status: "forbidden", error: "PKCE mismatch" });
          return;
        }
        if (!flow.ready) {
          sendJson(res, 200, { status: "pending" });
          return;
        }
        const token = `sbcli_test_${flowCounter}`;
        const user = { id: "usr_1", github_login: "alice" };
        const workspace = { id: "ws_1", name: "Acme", role: "owner", plan: "free" };
        state.tokens.set(token, { user, workspace });
        sendJson(res, 200, {
          status: "ready",
          token,
          expires_in: 3600,
          user,
          workspace,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/auth/logout") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        state.tokens.delete(authed.token);
        state.revokedTokens.push(authed.token);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/api/cli/status") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 200, {
          user: authed.session.user,
          workspace: authed.session.workspace,
          workspaces: [authed.session.workspace],
          connection: state.connectedProject ?? { connected: false },
          environments: state.environments,
          github_app_configured: true,
          mcp_endpoint: `${base}/mcp`,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/supabase/start") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const flowId = `flow_sb_${++flowCounter}`;
        state.flows.set(flowId, {
          kind: "supabase",
          challenge: body.challenge,
          redirectUri: body.redirect_uri ?? null,
          state: body.state ?? null,
          ready: false,
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 201, {
          flow_id: flowId,
          auth_url: `${base}/mock-approve?flow_id=${flowId}`,
          expires_in: 600,
          poll_interval_ms: state.pollIntervalMs,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/supabase/projects") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const flow = state.flows.get(body.flow_id);
        if (!flow || flow.kind !== "supabase") {
          sendJson(res, 404, { status: "expired", error: "Expired" });
          return;
        }
        if (pkceChallenge(body.code_verifier) !== flow.challenge) {
          sendJson(res, 403, { status: "forbidden", error: "PKCE mismatch" });
          return;
        }
        if (!flow.ready) {
          sendJson(res, 200, { status: "pending" });
          return;
        }
        sendJson(res, 200, {
          status: "ready",
          projects: [
            { ref: "abcdefghijklmnopqrst", name: "Acme Prod", organization_id: "org_1" },
            { ref: "zyxwvutsrqponmlkjihg", name: "Other DB", organization_id: "org_1" },
          ],
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/supabase/select") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const flow = state.flows.get(body.flow_id);
        if (!flow || pkceChallenge(body.code_verifier) !== flow.challenge) {
          sendJson(res, 403, { error: "PKCE mismatch" });
          return;
        }
        state.supabaseSelectCalls.push(body);
        const name = body.project_ref === "abcdefghijklmnopqrst" ? "Acme Prod" : "Other DB";
        const envObj = {
          id: "env_1",
          review_project_id: "rp_1",
          name: "production",
          project_name: name,
          project_ref: body.project_ref,
          postgres_version: "17.6",
          mcp_enabled: Boolean(body.enable_mcp),
          repository: null,
          branch: null,
          fix_branch: null,
          root: null,
          github_status: "unconfigured",
        };
        state.connectedProject = {
          connected: true,
          needs_reconnect: false,
          project_ref: body.project_ref,
          project_name: name,
        };
        state.environments = [envObj];
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 200, {
          connected: true,
          project_ref: body.project_ref,
          project_name: name,
          environment_id: "env_1",
          review_project_id: "rp_1",
          postgres_version: "17.6",
          mcp_enabled: Boolean(body.enable_mcp),
          mcp_endpoint: `${base}/mcp`,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/mcp/enable") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        state.enableMcpCalls.push(body);
        for (const envObj of state.environments) {
          if (envObj.id === body.environment_id) {
            envObj.mcp_enabled = true;
          }
        }
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 200, {
          environment_id: body.environment_id,
          mcp_enabled: true,
          mcp_endpoint: `${base}/mcp`,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/mcp/token") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const envObj = state.environments.find((e) => e.id === body.environment_id);
        if (!envObj || !envObj.mcp_enabled) {
          sendJson(res, 403, { error: "Choose an enabled environment." });
          return;
        }
        state.mcpTokenCalls.push(body);
        const rawTok = `mbtok_${++mcpTokenCounter}_${"k".repeat(43)}`.slice(0, 43);
        state.mintedMcpTokens.push(rawTok);
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 201, {
          grant_id: `grant_${mcpTokenCounter}`,
          token: rawTok,
          token_type: "Bearer",
          scope: "findings:read",
          client_name: body.client_name ?? "Coding agent",
          environment_id: body.environment_id,
          expires_in: 2_592_000,
          expires_at: Date.now() + 2_592_000_000,
          mcp_endpoint: `${base}/mcp`,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/github/start") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        state.githubStartCalls++;
        const flowId = `flow_gh_${++flowCounter}`;
        state.flows.set(flowId, {
          kind: "github",
          reviewProjectId: body.review_project_id,
          challenge: body.challenge,
          redirectUri: body.redirect_uri ?? null,
          state: body.state ?? null,
          ready: false,
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        sendJson(res, 201, {
          flow_id: flowId,
          auth_url: `${base}/mock-approve?flow_id=${flowId}`,
          review_project_id: body.review_project_id,
          expires_in: 600,
          poll_interval_ms: 10,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/github/repositories") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const flow = state.flows.get(body.flow_id);
        if (!flow || flow.kind !== "github") {
          sendJson(res, 404, { status: "expired", error: "Expired" });
          return;
        }
        if (pkceChallenge(body.code_verifier) !== flow.challenge) {
          sendJson(res, 403, { status: "forbidden", error: "PKCE mismatch" });
          return;
        }
        if (!flow.ready) {
          sendJson(res, 200, { status: "pending" });
          return;
        }
        sendJson(res, 200, {
          status: "ready",
          review_project_id: flow.reviewProjectId,
          repositories: [
            { id: 101, full_name: "acme-org/web-app", default_branch: "main" },
            { id: 202, full_name: "acme-org/other", default_branch: "main" },
          ],
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cli/github/select") {
        const authed = requireAuth(req, res);
        if (!authed) return;
        const body = await readJson(req);
        const flow = state.flows.get(body.flow_id);
        if (!flow || pkceChallenge(body.code_verifier) !== flow.challenge) {
          sendJson(res, 403, { error: "PKCE mismatch" });
          return;
        }
        if (typeof state.onGithubSelect === "function") {
          const custom = state.onGithubSelect(res, body);
          if (custom) return;
        }
        state.githubSelectCalls.push(body);
        const repoName = Number(body.repository_id) === 101 ? "acme-org/web-app" : "acme-org/other";
        if (state.environments[0]) {
          state.environments[0].repository = repoName;
          state.environments[0].branch = body.branch ?? "main";
          state.environments[0].fix_branch = body.fix_branch ?? null;
          state.environments[0].root = body.root ?? null;
          state.environments[0].github_status = "connected";
        }
        sendJson(res, 200, {
          connected: true,
          review_project_id: flow.reviewProjectId,
          repository: repoName,
          branch: body.branch ?? "main",
          fix_branch: body.fix_branch ?? null,
          root: body.root ?? null,
          verified_sha: "abc123def",
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      sendJson(res, 500, { error: String(error) });
    }
  });

  return {
    server,
    state,
    async listen() {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address();
      return {
        origin: `http://127.0.0.1:${port}`,
        mcpUrl: `http://127.0.0.1:${port}/mcp`,
      };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("resolveAppOrigin extracts web origin cleanly", () => {
  assert.equal(resolveAppOrigin(DEFAULT_MCP_URL), "https://app.supabeast.com");
  assert.equal(resolveAppOrigin("http://127.0.0.1:8787/mcp"), "http://127.0.0.1:8787");
});

test("credentials store enforces expiration, saving, loading, and clearing", () => {
  const dir = makeTempDir("sb-creds-");
  try {
    const opts = { homeDir: dir, env: { XDG_CONFIG_HOME: path.join(dir, "xdg") }, now: 1_000_000 };
    const savedPath = saveCredential(
      "https://app.supabeast.com",
      {
        token: "sbcli_secret",
        expiresAt: 2_000_000,
        user: { id: "u1", github_login: "alice" },
        workspace: { id: "w1", name: "Personal" },
      },
      opts,
    );
    assert.equal(savedPath, resolveCredentialsPath(opts));
    if (process.platform !== "win32") {
      assert.equal(statSync(savedPath).mode & 0o777, 0o600);
    }
    assert.equal(loadCredential("https://app.supabeast.com", opts).token, "sbcli_secret");
    assert.equal(
      loadCredential("https://app.supabeast.com", { ...opts, now: 2_000_001 }),
      null,
    );
    assert.equal(clearCredential("https://app.supabeast.com", opts), true);
    assert.equal(loadCredential("https://app.supabeast.com", opts), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local-project detects Supabase ref, GitHub HTTPS/SSH remotes, and git branch", () => {
  assert.equal(parseGitHubRemote("git@github.com:acme-org/web-app.git"), "acme-org/web-app");
  assert.equal(
    parseGitHubRemote("https://github.com/acme-org/web-app.git"),
    "acme-org/web-app",
  );
  assert.equal(parseGitHubRemote("https://gitlab.com/org/repo.git"), null);

  const dir = makeTempDir("sb-local-");
  try {
    mkdirSync(path.join(dir, "supabase", ".temp"), { recursive: true });
    writeFileSync(path.join(dir, "supabase", ".temp", "project-ref"), "abcdefghijklmnopqrst\n");
    mkdirSync(path.join(dir, ".git"), { recursive: true });
    writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/staging\n");
    writeFileSync(
      path.join(dir, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:acme-org/web-app.git\n',
    );
    assert.deepEqual(detectLocalProject({ cwd: dir }), {
      supabaseProjectRef: "abcdefghijklmnopqrst",
      githubRepository: "acme-org/web-app",
      gitBranch: "staging",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCliArgs supports cloud onboarding commands and validates combinations", () => {
  const parsed = parseCliArgs([
    "connect",
    "github",
    "--repo",
    "acme-org/web-app",
    "--branch",
    "staging",
    "--fix-branch",
    "main",
    "--root",
    "apps/api",
    "--no-browser",
    "-y",
  ]);
  assert.equal(parsed.command, "connect");
  assert.equal(parsed.connectTarget, "github");
  assert.equal(parsed.repo, "acme-org/web-app");
  assert.equal(parsed.branch, "staging");
  assert.equal(parsed.fixBranch, "main");
  assert.equal(parsed.root, "apps/api");
  assert.equal(parsed.noBrowser, true);
  assert.equal(parsed.yes, true);

  const clientSet = parseCliArgs(["--client=claude,cursor", "--scope=project"]);
  assert.deepEqual([...clientSet.clients], ["claude", "cursor"]);
  assert.equal(clientSet.scope, "project");

  assert.throws(() => parseCliArgs(["init", "--setup", "--local-only"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["login", "--open", "--no-browser"]), /Cannot combine/);
});

test("isHeadlessOrRemote identifies SSH, CI, headless Linux, BROWSER=none, and desktop/WSL sessions", () => {
  assert.equal(isHeadlessOrRemote({ env: { SSH_CONNECTION: "1.2.3.4 22" }, platform: "darwin" }), true);
  assert.equal(isHeadlessOrRemote({ env: { CI: "true" }, platform: "darwin" }), true);
  assert.equal(isHeadlessOrRemote({ env: { GITHUB_ACTIONS: "true" }, platform: "linux" }), true);
  assert.equal(isHeadlessOrRemote({ env: { BROWSER: "none" }, platform: "darwin" }), true);
  assert.equal(isHeadlessOrRemote({ env: {}, platform: "linux" }), true);

  assert.equal(isHeadlessOrRemote({ env: { DISPLAY: ":0" }, platform: "linux" }), false);
  assert.equal(isHeadlessOrRemote({ env: { WAYLAND_DISPLAY: "wayland-0" }, platform: "linux" }), false);
  assert.equal(isHeadlessOrRemote({ env: { WSL_DISTRO_NAME: "Ubuntu" }, platform: "linux" }), false);
  assert.equal(isHeadlessOrRemote({ env: {}, platform: "darwin" }), false);
});

test("cloud CLI flows support login with loopback callback, connect supabase/github, status, logout, and end-to-end init", async () => {
  const mock = createMockCloudServer();
  const homeDir = makeTempDir("sb-cloud-home-");
  const cwd = makeTempDir("sb-cloud-cwd-");
  mkdirSync(path.join(cwd, "supabase", ".temp"), { recursive: true });
  writeFileSync(path.join(cwd, "supabase", ".temp", "project-ref"), "abcdefghijklmnopqrst\n");
  mkdirSync(path.join(cwd, ".git"), { recursive: true });
  writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/staging\n");
  writeFileSync(
    path.join(cwd, ".git", "config"),
    '[remote "origin"]\n\turl = https://github.com/acme-org/web-app.git\n',
  );

  try {
    const { origin, mcpUrl } = await mock.listen();
    const env = { XDG_CONFIG_HOME: path.join(homeDir, "xdg") };

    const openAndFollow = async (url) => {
      await fetch(url, { redirect: "follow" });
      return { launched: true };
    };

    // 1. `login` with auto-opened browser on desktop host
    {
      const streams = captureStreams();
      const code = await runCli(["login", "--url", mcpUrl, "--json"], {
        cwd,
        homeDir,
        env,
        platform: "darwin",
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        openBrowserImpl: openAndFollow,
      });
      assert.equal(code, 0, streams.getErr());
      const out = JSON.parse(streams.getOut());
      assert.equal(out.ok, true);
      assert.equal(out.user.github_login, "alice");
      assert.ok(loadCredential(origin, { env, homeDir }));
    }

    // 2. `connect supabase` auto-picks local project ref & enables MCP
    {
      const streams = captureStreams();
      const code = await runCli(["connect", "supabase", "--url", mcpUrl, "--json"], {
        cwd,
        homeDir,
        env,
        platform: "darwin",
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        openBrowserImpl: openAndFollow,
      });
      assert.equal(code, 0, streams.getErr());
      const out = JSON.parse(streams.getOut());
      assert.equal(out.project_ref, "abcdefghijklmnopqrst");
      assert.equal(out.mcp_enabled, true);
      assert.equal(mock.state.supabaseSelectCalls.length, 1);
      assert.equal(mock.state.supabaseSelectCalls[0].enable_mcp, true);
    }

    // 3. `connect github` with `--branch` / `--fix-branch` / `--root` + local repo auto-match
    {
      const streams = captureStreams();
      const code = await runCli(
        [
          "connect",
          "github",
          "--url",
          mcpUrl,
          "--branch",
          "staging",
          "--fix-branch",
          "main",
          "--root",
          "apps/api",
          "--json",
        ],
        {
          cwd,
          homeDir,
          env,
          platform: "darwin",
          stdout: streams.stdout,
          stderr: streams.stderr,
          pollIntervalMs: 10,
          timeoutMs: 5_000,
          openBrowserImpl: openAndFollow,
        },
      );
      assert.equal(code, 0, streams.getErr());
      const out = JSON.parse(streams.getOut());
      assert.equal(out.repository, "acme-org/web-app");
      assert.equal(out.branch, "staging");
      assert.equal(out.fix_branch, "main");
      assert.equal(out.root, "apps/api");
    }

    // 4. `status --json` reports workspace, environment, and local detection
    {
      const streams = captureStreams();
      const code = await runCli(["status", "--url", mcpUrl, "--json"], {
        cwd,
        homeDir,
        env,
        stdout: streams.stdout,
        stderr: streams.stderr,
      });
      assert.equal(code, 0, streams.getErr());
      const out = JSON.parse(streams.getOut());
      assert.equal(out.authenticated, true);
      assert.equal(out.connection.project_ref, "abcdefghijklmnopqrst");
      assert.equal(out.environments[0].repository, "acme-org/web-app");
      assert.equal(out.local.githubRepository, "acme-org/web-app");
    }

    // 5. `logout` revokes server token and clears credentials
    {
      const streams = captureStreams();
      const code = await runCli(["logout", "--url", mcpUrl, "--json"], {
        cwd,
        homeDir,
        env,
        stdout: streams.stdout,
        stderr: streams.stderr,
      });
      assert.equal(code, 0, streams.getErr());
      assert.equal(JSON.parse(streams.getOut()).cleared, true);
      assert.equal(loadCredential(origin, { env, homeDir }), null);
      assert.equal(mock.state.revokedTokens.length, 1);
    }

    // 6. Full `init --setup` from logged-out state (`--no-browser` polling fallback + agent setup)
    {
      mock.state.connectedProject = null;
      mock.state.environments = [];
      const streams = captureStreams();
      const pending = runCli(
        [
          "init",
          "--setup",
          "--no-browser",
          "--skip-github",
          "--client",
          "claude",
          "--scope",
          "project",
          "--url",
          mcpUrl,
          "--json",
        ],
        {
          cwd,
          homeDir,
          env,
          stdout: streams.stdout,
          stderr: streams.stderr,
          pollIntervalMs: 10,
          timeoutMs: 5_000,
        },
      );

      // Approve flows asynchronously as they are created while CLI polls in --no-browser mode
      const approved = new Set();
      const timer = setInterval(async () => {
        for (const [flowId, flow] of mock.state.flows.entries()) {
          if (!flow.ready && !approved.has(flowId)) {
            approved.add(flowId);
            await fetch(`${origin}/mock-approve?flow_id=${flowId}`);
          }
        }
      }, 15);

      const code = await pending;
      clearInterval(timer);
      assert.equal(code, 0, streams.getErr());
      const out = JSON.parse(streams.getOut());
      assert.equal(out.cloud.supabase.project_ref, "abcdefghijklmnopqrst");
      assert.equal(out.cloud.supabase.mcp_enabled, true);
      assert.equal(out.cloud.github.skipped, true);
      const mcpJson = JSON.parse(readFileSync(path.join(cwd, ".mcp.json"), "utf8"));
      assert.equal(mcpJson.mcpServers.supabeast.url, mcpUrl);
    }

    // 7. Interactive `init` reuses connected environment and auto-enables MCP when previously disabled
    {
      mock.state.environments[0].mcp_enabled = false;
      const streams = captureStreams();
      const answers = [true, false]; // keep Supabase project -> skip GitHub link
      const code = await runCli(
        ["init", "--client", "cursor", "--scope", "project", "--url", mcpUrl],
        {
          cwd,
          homeDir,
          env,
          stdout: streams.stdout,
          stderr: streams.stderr,
          isInteractiveImpl: () => true,
          createPrompterImpl: () => ({
            confirm: async () => answers.shift() ?? false,
            input: async (_q, def) => def,
            select: async (_q, items) => items[0].value,
          }),
        },
      );
      assert.equal(code, 0, streams.getErr());
      assert.equal(mock.state.enableMcpCalls.length, 1);
      assert.equal(mock.state.environments[0].mcp_enabled, true);
      assert.match(streams.getOut(), /Cloud workspace:/);
      assert.match(streams.getOut(), /Remote MCP: enabled/);
    }

    // 8. Interactive Enter-to-open: prints portable URL first, opens browser only after Enter, and leaves no redirect_uri
    {
      clearCredential(origin, { env, homeDir });
      const stdin = new PassThrough();
      stdin.isTTY = true;
      const streams = captureStreams();
      const openCalls = [];
      let latestAuthUrl = null;
      const pending = runCli(["login", "--url", mcpUrl], {
        cwd,
        homeDir,
        env: { ...env },
        platform: "darwin",
        stdin,
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        isInteractiveImpl: () => true,
        openBrowserImpl: async (url) => {
          openCalls.push(url);
          await fetch(url, { redirect: "follow" });
          return { launched: true };
        },
      });

      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && !streams.getOut().includes("Press Enter to open")) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(openCalls.length, 0);
      assert.match(streams.getOut(), /To sign in to SupaBeast, open this URL in any browser/);
      for (const flow of mock.state.flows.values()) {
        latestAuthUrl = flow;
      }
      assert.equal(latestAuthUrl.redirectUri, null);

      stdin.write("\r");
      const code = await pending;
      assert.equal(code, 0, streams.getErr());
      assert.equal(openCalls.length, 1);
      assert.equal(stdin.listenerCount("data"), 0);
      stdin.destroy();
    }

    // 9. Interactive copy/paste into another browser/remote machine WITHOUT pressing Enter + stdin still usable
    {
      clearCredential(origin, { env, homeDir });
      const stdin = new PassThrough();
      stdin.isTTY = true;
      const streams = captureStreams();
      const openCalls = [];
      const flowCountBefore = mock.state.flows.size;
      const pending = runCli(["login", "--url", mcpUrl], {
        cwd,
        homeDir,
        env: { ...env },
        platform: "darwin",
        stdin,
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        isInteractiveImpl: () => true,
        openBrowserImpl: async (url) => {
          openCalls.push(url);
          return { launched: true };
        },
      });

      const deadline = Date.now() + 2_000;
      let createdFlowId = null;
      while (Date.now() < deadline && !createdFlowId) {
        if (mock.state.flows.size > flowCountBefore) {
          createdFlowId = [...mock.state.flows.keys()].at(-1);
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(createdFlowId);
      // Approve externally without touching stdin at all
      await fetch(`${origin}/mock-approve?flow_id=${createdFlowId}`);
      const code = await pending;
      assert.equal(code, 0, streams.getErr());
      assert.equal(openCalls.length, 0);
      assert.equal(stdin.listenerCount("data"), 0);
      stdin.destroy();
    }

    // 10. Explicit `useCallbackServer: true` continues supporting loopback acceleration
    {
      const flowRes = await runBrowserFlow({
        appOrigin: origin,
        startPath: "/api/cli/auth/start",
        pollPath: "/api/cli/auth/poll",
        env: {},
        platform: "darwin",
        useCallbackServer: true,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        openBrowserImpl: async (url) => {
          await fetch(url, { redirect: "follow" });
          return { launched: true };
        },
      });
      assert.equal(flowRes.data.status, "ready");
    }

    // 11. Ctrl+C (`\x03`) cancels interactive wait with exit code 130
    {
      clearCredential(origin, { env, homeDir });
      const stdin = new PassThrough();
      stdin.isTTY = true;
      const streams = captureStreams();
      const pending = runCli(["login", "--url", mcpUrl], {
        cwd,
        homeDir,
        env: { ...env },
        platform: "darwin",
        stdin,
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        isInteractiveImpl: () => true,
        openBrowserImpl: async () => ({ launched: true }),
      });

      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && !streams.getOut().includes("Press Enter to open")) {
        await new Promise((r) => setTimeout(r, 10));
      }
      stdin.write("\x03");
      const code = await pending;
      assert.equal(code, 130);
      assert.match(streams.getErr(), /Cancelled\./);
      assert.equal(stdin.listenerCount("data"), 0);
      stdin.destroy();
    }

    // 12. `--open` launches browser immediately in interactive mode without waiting for Enter
    {
      clearCredential(origin, { env, homeDir });
      const stdin = new PassThrough();
      stdin.isTTY = true;
      const streams = captureStreams();
      const openCalls = [];
      const code = await runCli(["login", "--open", "--url", mcpUrl], {
        cwd,
        homeDir,
        env: { ...env },
        platform: "darwin",
        stdin,
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        isInteractiveImpl: () => true,
        openBrowserImpl: async (url) => {
          openCalls.push(url);
          await fetch(url, { redirect: "follow" });
          return { launched: true };
        },
      });
      assert.equal(code, 0, streams.getErr());
      assert.equal(openCalls.length, 1);
      stdin.destroy();
    }

    // 13. Poll loop retries transient network error, 429 Retry-After, and 503 cleanly
    {
      clearCredential(origin, { env, homeDir });
      let pollAttempt = 0;
      const baseFetch = fetch;
      const flakyFetch = async (url, init) => {
        if (String(url).endsWith("/api/cli/auth/poll")) {
          pollAttempt++;
          if (pollAttempt === 1) {
            throw Error("transient ECONNRESET");
          }
          if (pollAttempt === 2) {
            return new Response(JSON.stringify({ error: "Too many attempts" }), {
              status: 429,
              headers: { "Content-Type": "application/json", "Retry-After": "0" },
            });
          }
          if (pollAttempt === 3) {
            return new Response(JSON.stringify({ error: "Service unavailable" }), {
              status: 503,
              headers: { "Content-Type": "application/json" },
            });
          }
        }
        return baseFetch(url, init);
      };

      const streams = captureStreams();
      const code = await runCli(["login", "--url", mcpUrl, "--json"], {
        cwd,
        homeDir,
        env,
        platform: "darwin",
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        fetchImpl: flakyFetch,
        openBrowserImpl: openAndFollow,
      });
      assert.equal(code, 0, streams.getErr());
      assert.ok(pollAttempt >= 4);
    }

    // 14. Clear diagnostic error when target host returns 401 ("Sign in first.") or 404 HTML on /api/cli/auth/start
    {
      const streams = captureStreams();
      const code = await runCli(["login", "--url", mcpUrl], {
        cwd,
        homeDir,
        env,
        stdout: streams.stdout,
        stderr: streams.stderr,
        fetchImpl: async () =>
          new Response("<p>Sign in first.</p>", {
            status: 401,
            headers: { "Content-Type": "text/html" },
          }),
      });
      assert.equal(code, 1);
      assert.match(
        streams.getErr(),
        /CLI authentication at .* failed \(HTTP 401.*Confirm .* has CLI onboarding deployed/,
      );
    }

    // 15. Headless Linux without DISPLAY/WAYLAND_DISPLAY skips browser launch, prints notice + URL, and polls cleanly
    {
      clearCredential(origin, { env, homeDir });
      const streams = captureStreams();
      const openCalls = [];
      const flowCountBefore = mock.state.flows.size;
      const pending = runCli(["login", "--url", mcpUrl], {
        cwd,
        homeDir,
        env: { ...env },
        platform: "linux",
        stdin: new PassThrough(),
        stdout: streams.stdout,
        stderr: streams.stderr,
        pollIntervalMs: 10,
        timeoutMs: 5_000,
        openBrowserImpl: async (url) => {
          openCalls.push(url);
          return { launched: true };
        },
      });

      const deadline = Date.now() + 2_000;
      let createdFlowId = null;
      while (Date.now() < deadline && !createdFlowId) {
        if (mock.state.flows.size > flowCountBefore) {
          createdFlowId = [...mock.state.flows.keys()].at(-1);
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(createdFlowId);
      await fetch(`${origin}/mock-approve?flow_id=${createdFlowId}`);
      const code = await pending;
      assert.equal(code, 0, streams.getErr());
      assert.equal(openCalls.length, 0);
      assert.match(streams.getOut(), /Headless or remote environment detected/);
      assert.match(streams.getOut(), /mock-approve\?flow_id=/);
    }

    // 16. Real CLI subprocess keeps event loop alive during poll sleep (no unsettled top-level await warning)
    {
      const subEnv = { ...env, APPDATA: env.XDG_CONFIG_HOME };
      clearCredential(origin, { env: subEnv, homeDir });
      mock.state.pollIntervalMs = 40;
      const wrapperBin = fileURLToPath(
        new URL("../packages/cli/bin/cli.mjs", import.meta.url),
      );
      const flowCountBefore = mock.state.flows.size;
      const child = spawn(
        process.execPath,
        [wrapperBin, "login", "--no-browser", "--url", mcpUrl, "--json"],
        {
          cwd,
          env: {
            ...process.env,
            HOME: homeDir,
            USERPROFILE: homeDir,
            XDG_CONFIG_HOME: subEnv.XDG_CONFIG_HOME,
            APPDATA: subEnv.APPDATA,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let childStdout = "";
      let childStderr = "";
      child.stdout.on("data", (chunk) => {
        childStdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        childStderr += chunk.toString("utf8");
      });

      const exitPromise = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code));
      });

      try {
        const deadline = Date.now() + 3_000;
        let createdFlowId = null;
        while (Date.now() < deadline && !createdFlowId) {
          if (mock.state.flows.size > flowCountBefore) {
            createdFlowId = [...mock.state.flows.keys()].at(-1);
            break;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(createdFlowId, "Expected CLI subprocess to initiate auth flow");

        // Let the subprocess traverse multiple 40ms poll sleep ticks with zero other ref'd handles.
        await new Promise((r) => setTimeout(r, 150));
        await fetch(`${origin}/mock-approve?flow_id=${createdFlowId}`);

        const exitCode = await exitPromise;
        assert.equal(exitCode, 0, childStderr);
        assert.doesNotMatch(childStderr, /unsettled top-level await/i);
        const parsed = JSON.parse(childStdout);
        assert.equal(parsed.ok, true);
        assert.equal(parsed.user.github_login, "alice");
        assert.ok(loadCredential(origin, { env: subEnv, homeDir }));
      } finally {
        mock.state.pollIntervalMs = 10;
        if (child.exitCode === null) {
          child.kill("SIGKILL");
        }
      }
    }

    // 17. Interactive `init` asks only read-only deployed branch (defaulting to repo default), preserving optional `--fix-branch` flag
    {
      mock.state.environments[0].repository = null;
      mock.state.environments[0].branch = null;
      mock.state.environments[0].fix_branch = null;
      mock.state.environments[0].root = null;
      mock.state.environments[0].mcp_enabled = true;
      mock.state.githubSelectCalls = [];

      const streams = captureStreams();
      const confirmAnswers = [true, true, true]; // keep Supabase -> link GitHub -> link local repo
      const askedInputs = [];
      const code = await runCli(
        ["init", "--open", "--client", "cursor", "--scope", "project", "--url", mcpUrl],
        {
          cwd,
          homeDir,
          env,
          platform: "darwin",
          stdout: streams.stdout,
          stderr: streams.stderr,
          pollIntervalMs: 10,
          timeoutMs: 5_000,
          openBrowserImpl: openAndFollow,
          isInteractiveImpl: () => true,
          createPrompterImpl: () => ({
            confirm: async () => confirmAnswers.shift() ?? false,
            input: async (q, def) => {
              askedInputs.push(q);
              return def;
            },
            select: async (_q, items) => items[0].value,
          }),
        },
      );
      assert.equal(code, 0, streams.getErr());
      assert.match(
        streams.getOut(),
        /SupaBeast reads the deployed branch of acme-org\/web-app \(read-only\)/,
      );
      assert.deepEqual(askedInputs, ["Branch deployed to your connected database"]);
      assert.deepEqual(mock.state.githubSelectCalls, [
        {
          flow_id: mock.state.githubSelectCalls[0]?.flow_id,
          code_verifier: mock.state.githubSelectCalls[0]?.code_verifier,
          repository_id: 101,
          branch: "main",
        },
      ]);
      assert.equal(Object.hasOwn(mock.state.githubSelectCalls[0], "fix_branch"), false);
      assert.equal(Object.hasOwn(mock.state.githubSelectCalls[0], "root"), false);
      assert.match(streams.getOut(), /acme-org\/web-app \(branch: main\)/);

      // Verify `status` renders concise read-only `branch: main` (no `fix PRs` copy) even if `--fix-branch` was set
      const flagStreams = captureStreams();
      const flagCode = await runCli(
        ["connect", "github", "--open", "--branch", "main", "--fix-branch", "staging", "--url", mcpUrl],
        {
          cwd,
          homeDir,
          env,
          platform: "darwin",
          stdout: flagStreams.stdout,
          stderr: flagStreams.stderr,
          pollIntervalMs: 10,
          timeoutMs: 5_000,
          openBrowserImpl: openAndFollow,
        },
      );
      assert.equal(flagCode, 0, flagStreams.getErr());

      const statusStreams = captureStreams();
      const statusCode = await runCli(["status", "--url", mcpUrl], {
        cwd,
        homeDir,
        env,
        stdout: statusStreams.stdout,
        stderr: statusStreams.stderr,
      });
      assert.equal(statusCode, 0, statusStreams.getErr());
      assert.match(statusStreams.getOut(), /acme-org\/web-app \(branch: main\)/);
      assert.doesNotMatch(statusStreams.getOut(), /fix PRs/);
    }

    // 18. Interactive `connect github` retries typo branch in-place without restarting browser OAuth
    {
      mock.state.githubStartCalls = 0;
      mock.state.githubSelectCalls = [];
      let selectAttempt = 0;
      mock.state.onGithubSelect = (res, body) => {
        selectAttempt++;
        if (selectAttempt === 1) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `Branch "${body.branch}" was not found on GitHub.` }));
          return true;
        }
        return false;
      };

      const streams = captureStreams();
      const confirmAnswers = [true, true]; // accept local repo -> retry on 400
      const inputAnswers = ["typo-branch", "main"];
      try {
        const code = await runCli(["connect", "github", "--open", "--url", mcpUrl], {
          cwd,
          homeDir,
          env,
          platform: "darwin",
          stdout: streams.stdout,
          stderr: streams.stderr,
          pollIntervalMs: 10,
          timeoutMs: 5_000,
          openBrowserImpl: openAndFollow,
          isInteractiveImpl: () => true,
          createPrompterImpl: () => ({
            confirm: async () => confirmAnswers.shift() ?? false,
            input: async () => inputAnswers.shift() ?? "",
            select: async (_q, items) => items[0].value,
          }),
        });
        assert.equal(code, 0, streams.getErr());
        assert.equal(mock.state.githubStartCalls, 1);
        assert.equal(mock.state.githubSelectCalls.length, 1);
        assert.equal(mock.state.githubSelectCalls[0].branch, "main");
        assert.match(streams.getOut(), /Branch "typo-branch" was not found on GitHub\./);
        assert.match(streams.getOut(), /acme-org\/web-app \(branch: main\)/);
      } finally {
        mock.state.onGithubSelect = null;
      }
    }

    // 19. Auto-detected T3 Code & Antigravity receive minted 30-day Bearer headers with 0600 perms, project scope omits tokens, and --local-only preserves them
    {
      const isolatedHome = makeTempDir("sb-t3-home-");
      const isolatedCwd = makeTempDir("sb-t3-cwd-");
      const credDir = path.join(isolatedHome, ".config", "supabeast");
      const isolatedEnv = { XDG_CONFIG_HOME: path.join(isolatedHome, ".config") };
      try {
        saveCredential(
          origin,
          {
            token: [...mock.state.tokens.keys()][0],
            expiresAt: Date.now() + 3_600_000,
            user: { id: "usr_1", github_login: "alice" },
            workspace: { id: "ws_1", name: "Acme", role: "owner", plan: "free" },
          },
          { homeDir: isolatedHome, env: isolatedEnv },
        );

        const t3Prof1Dir = path.join(
          isolatedHome,
          ".t3",
          "userdata",
          "providers",
          "antigravity",
          "hash_one",
          "config",
        );
        const t3Prof2Acp = path.join(
          isolatedHome,
          ".t3",
          "userdata",
          "providers",
          "antigravity",
          "hash_two",
          "antigravity-acp",
        );
        const agyDir = path.join(isolatedHome, ".gemini", "config");
        mkdirSync(t3Prof1Dir, { recursive: true });
        mkdirSync(t3Prof2Acp, { recursive: true });
        mkdirSync(agyDir, { recursive: true });
        writeFileSync(
          path.join(t3Prof1Dir, "mcp_config.json"),
          JSON.stringify({
            mcpServers: {
              "linear-supabeast": {
                serverUrl: "https://mcp.linear.app/mcp",
                headers: { Authorization: "Bearer lin_existing" },
              },
            },
          }),
          "utf8",
        );

        mock.state.environments[0].mcp_enabled = true;
        mock.state.mcpTokenCalls = [];
        mock.state.mintedMcpTokens = [];

        const streams = captureStreams();
        const code = await runCli(
          ["init", "--setup", "--yes", "--skip-github", "--url", mcpUrl],
          {
            cwd: isolatedCwd,
            homeDir: isolatedHome,
            env: isolatedEnv,
            platform: "darwin",
            hostname: "devbox",
            stdout: streams.stdout,
            stderr: streams.stderr,
            pollIntervalMs: 10,
            timeoutMs: 5_000,
            openBrowserImpl: openAndFollow,
            isInteractiveImpl: () => false,
          },
        );
        assert.equal(code, 0, streams.getErr());

        assert.deepEqual(mock.state.mcpTokenCalls, [
          {
            environment_id: "env_1",
            client_name: "Antigravity (devbox)",
            replace_existing: true,
          },
          {
            environment_id: "env_1",
            client_name: "T3 Code (Antigravity) (devbox)",
            replace_existing: true,
          },
        ]);

        const [agyTok, t3Tok] = mock.state.mintedMcpTokens;
        assert.ok(agyTok && t3Tok && agyTok !== t3Tok);

        // Zero token leakage in stdout or stderr
        assert.equal(streams.getOut().includes(agyTok), false);
        assert.equal(streams.getOut().includes(t3Tok), false);
        assert.equal(streams.getErr().includes(agyTok), false);
        assert.equal(streams.getErr().includes(t3Tok), false);
        assert.match(streams.getOut(), /30-day Bearer token configured/);
        assert.match(streams.getOut(), /Start a new thread\/chat/);

        const agyCfgPath = path.join(agyDir, "mcp_config.json");
        const t3Cfg1Path = path.join(t3Prof1Dir, "mcp_config.json");
        const t3Cfg2Path = path.join(
          isolatedHome,
          ".t3",
          "userdata",
          "providers",
          "antigravity",
          "hash_two",
          "config",
          "mcp_config.json",
        );

        assert.deepEqual(JSON.parse(readFileSync(agyCfgPath, "utf8")), {
          mcpServers: {
            supabeast: {
              serverUrl: mcpUrl,
              headers: { Authorization: `Bearer ${agyTok}` },
            },
          },
        });
        assert.deepEqual(JSON.parse(readFileSync(t3Cfg1Path, "utf8")), {
          mcpServers: {
            "linear-supabeast": {
              serverUrl: "https://mcp.linear.app/mcp",
              headers: { Authorization: "Bearer lin_existing" },
            },
            supabeast: {
              serverUrl: mcpUrl,
              headers: { Authorization: `Bearer ${t3Tok}` },
            },
          },
        });
        assert.deepEqual(JSON.parse(readFileSync(t3Cfg2Path, "utf8")), {
          mcpServers: {
            supabeast: {
              serverUrl: mcpUrl,
              headers: { Authorization: `Bearer ${t3Tok}` },
            },
          },
        });
        if (process.platform !== "win32") {
          assert.equal(statSync(agyCfgPath).mode & 0o777, 0o600);
          assert.equal(statSync(t3Cfg1Path).mode & 0o777, 0o600);
          assert.equal(statSync(t3Cfg2Path).mode & 0o777, 0o600);
        }

        // Project scope never requests /api/cli/mcp/token and never writes headers
        mock.state.mcpTokenCalls = [];
        const projStreams = captureStreams();
        const projCode = await runCli(
          [
            "init",
            "--setup",
            "--yes",
            "--skip-github",
            "--client",
            "t3",
            "--scope",
            "project",
            "--url",
            mcpUrl,
          ],
          {
            cwd: isolatedCwd,
            homeDir: isolatedHome,
            env: isolatedEnv,
            platform: "darwin",
            hostname: "devbox",
            stdout: projStreams.stdout,
            stderr: projStreams.stderr,
            pollIntervalMs: 10,
            timeoutMs: 5_000,
            openBrowserImpl: openAndFollow,
            isInteractiveImpl: () => false,
          },
        );
        assert.equal(projCode, 0, projStreams.getErr());
        assert.equal(mock.state.mcpTokenCalls.length, 0);
        assert.deepEqual(
          JSON.parse(readFileSync(path.join(isolatedCwd, ".agents", "mcp_config.json"), "utf8")),
          { mcpServers: { supabeast: { serverUrl: mcpUrl } } },
        );

        // --local-only preserves existing Bearer headers and never prints them in --json output
        const localStreams = captureStreams();
        const localCode = await runCli(
          ["--client", "t3,antigravity", "--local-only", "--json", "--url", mcpUrl],
          {
            cwd: isolatedCwd,
            homeDir: isolatedHome,
            env: isolatedEnv,
            platform: "darwin",
            stdout: localStreams.stdout,
            stderr: localStreams.stderr,
          },
        );
        assert.equal(localCode, 0, localStreams.getErr());
        assert.equal(mock.state.mcpTokenCalls.length, 0);
        assert.equal(localStreams.getOut().includes(agyTok), false);
        assert.equal(localStreams.getOut().includes(t3Tok), false);
        assert.equal(
          JSON.parse(readFileSync(t3Cfg1Path, "utf8")).mcpServers.supabeast.headers.Authorization,
          `Bearer ${t3Tok}`,
        );
        assert.equal(
          JSON.parse(readFileSync(agyCfgPath, "utf8")).mcpServers.supabeast.headers.Authorization,
          `Bearer ${agyTok}`,
        );
      } finally {
        void credDir;
        rmSync(isolatedHome, { recursive: true, force: true });
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
    }
  } finally {
    await mock.close();
    rmSync(homeDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
