import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectClientConfig, resolveClientTargets } from "./clients.mjs";
import {
  AUTH_SERVER_PATH,
  DEFAULT_MCP_URL,
  PROTECTED_RESOURCE_PATH,
  SUPPORTED_CLIENTS,
} from "./constants.mjs";

const REQUEST_TIMEOUT_MS = 8_000;

async function fetchJsonCheck(fetchImpl, url, label, validate) {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { label, url, ok: false, status: response.status, detail: `HTTP ${response.status}` };
    }
    const payload = await response.json();
    const issue = validate(payload);
    if (issue) {
      return { label, url, ok: false, status: response.status, detail: issue };
    }
    return { label, url, ok: true, status: response.status, detail: "OK" };
  } catch (error) {
    return {
      label,
      url,
      ok: false,
      status: null,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Probe OAuth discovery metadata and unauthenticated MCP 401 challenge on the Remote MCP endpoint. */
export async function probeRemoteMcp(options = {}) {
  const { url = DEFAULT_MCP_URL, fetchImpl = fetch } = options;
  const origin = new URL(url).origin;

  const resourceCheck = await fetchJsonCheck(
    fetchImpl,
    `${origin}${PROTECTED_RESOURCE_PATH}`,
    "OAuth protected resource metadata",
    (data) =>
      data &&
      typeof data.resource === "string" &&
      Array.isArray(data.authorization_servers) &&
      data.authorization_servers.length > 0
        ? null
        : "Missing resource or authorization_servers fields",
  );

  const authServerCheck = await fetchJsonCheck(
    fetchImpl,
    `${origin}${AUTH_SERVER_PATH}`,
    "OAuth authorization server metadata",
    (data) =>
      data &&
      typeof data.authorization_endpoint === "string" &&
      typeof data.token_endpoint === "string" &&
      typeof data.registration_endpoint === "string"
        ? null
        : "Missing authorization_endpoint, token_endpoint, or registration_endpoint",
  );

  let challengeCheck;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const wwwAuth = response.headers.get("www-authenticate") ?? "";
    const ok =
      response.status === 401 &&
      /bearer/i.test(wwwAuth) &&
      wwwAuth.includes("resource_metadata=");
    challengeCheck = {
      label: "MCP OAuth challenge",
      url,
      ok,
      status: response.status,
      detail: ok
        ? "401 Bearer challenge advertising resource_metadata"
        : `Expected HTTP 401 Bearer resource_metadata challenge, got HTTP ${response.status}`,
    };
  } catch (error) {
    challengeCheck = {
      label: "MCP OAuth challenge",
      url,
      ok: false,
      status: null,
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const checks = [resourceCheck, authServerCheck, challengeCheck];
  return {
    endpoint: url,
    ok: checks.every((c) => c.ok),
    checks,
  };
}

/** Inspect local Remote MCP configuration and SKILL.md installation across supported clients. */
export function inspectLocalState(options = {}) {
  const {
    url = DEFAULT_MCP_URL,
    homeDir = os.homedir(),
    cwd = process.cwd(),
    env = process.env,
    pathApi = path,
  } = options;

  const clients = [];
  const skillPaths = new Set();

  for (const clientId of SUPPORTED_CLIENTS) {
    for (const scope of ["user", "project"]) {
      const targets = resolveClientTargets(clientId, { scope, homeDir, cwd, env, pathApi, url });
      for (const target of targets) {
        const configState = inspectClientConfig(target);
        skillPaths.add(target.skillPath);
        clients.push({
          clientId,
          label: target.label,
          scope,
          configPath: target.configPath,
          configStatus: configState.status,
          configuredUrl: configState.configuredUrl,
          authMode: configState.authMode,
          skillPath: target.skillPath,
          skillInstalled: existsSync(target.skillPath),
        });
      }
    }
  }

  return {
    clients,
    skills: [...skillPaths].map((skillPath) => ({
      path: skillPath,
      installed: existsSync(skillPath),
    })),
  };
}
