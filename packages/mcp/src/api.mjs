import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import { openBrowser, startLoopbackCallbackServer } from "./browser.mjs";

const CLI_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_FLOW_TIMEOUT_MS = 300_000;

/** Generate an RFC 7636 PKCE verifier + S256 challenge pair. */
export function createPkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Send an authenticated or anonymous JSON request to the SupaBeast CLI HTTP API. */
export async function cliRequest(options) {
  const {
    appOrigin,
    path,
    method = "POST",
    token,
    body,
    fetchImpl = fetch,
    timeoutMs = CLI_REQUEST_TIMEOUT_MS,
  } = options;

  const headers = {
    Accept: "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };

  const response = await fetchImpl(`${appOrigin}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  return { ok: response.ok, status: response.status, data };
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** Run a PKCE-bound browser authorization flow with loopback callback acceleration and polling fallback. */
export async function runBrowserFlow(options) {
  const {
    appOrigin,
    startPath,
    pollPath,
    startBody = {},
    token,
    noBrowser = false,
    deviceName = `SupaBeast CLI (${os.hostname()})`,
    fetchImpl = fetch,
    openBrowserImpl = openBrowser,
    startCallbackServerImpl = startLoopbackCallbackServer,
    stdout,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    timeoutMs = DEFAULT_FLOW_TIMEOUT_MS,
    json = false,
  } = options;

  const pkce = createPkcePair();
  const state = randomBytes(24).toString("base64url");
  const callbackServer = noBrowser ? null : await startCallbackServerImpl(state);

  try {
    const startRes = await cliRequest({
      appOrigin,
      path: startPath,
      method: "POST",
      token,
      fetchImpl,
      body: {
        ...startBody,
        challenge: pkce.challenge,
        device_name: deviceName,
        ...(callbackServer ? { redirect_uri: callbackServer.redirectUri, state } : {}),
      },
    });
    if (!startRes.ok || !startRes.data?.flow_id || !startRes.data?.auth_url) {
      throw Error(startRes.data?.error || `Failed to start authorization (${startRes.status})`);
    }

    const { flow_id: flowId, auth_url: authUrl } = startRes.data;
    if (!json && stdout) {
      stdout.write(`Open this URL in your browser to continue:\n  ${authUrl}\n`);
    }
    if (!noBrowser) {
      const launched = await openBrowserImpl(authUrl);
      if (!launched.launched && !json && stdout) {
        stdout.write("Could not open a browser automatically. Open the URL above manually.\n");
      }
    }

    const deadline = Date.now() + Math.min(timeoutMs, (startRes.data.expires_in ?? 600) * 1_000);
    const callbackPromise = callbackServer ? callbackServer.waitForCallback(deadline - Date.now()) : null;
    let callbackDone = false;

    while (Date.now() < deadline) {
      const pollRes = await cliRequest({
        appOrigin,
        path: pollPath,
        method: "POST",
        token,
        fetchImpl,
        body: { flow_id: flowId, code_verifier: pkce.verifier },
      });

      const status = pollRes.data?.status;
      if (pollRes.ok && status === "ready") {
        return {
          flowId,
          verifier: pkce.verifier,
          startData: startRes.data,
          data: pollRes.data,
        };
      }
      if (status === "failed" || status === "expired" || status === "forbidden") {
        throw Error(pollRes.data?.error || "Authorization did not succeed.");
      }
      if (!pollRes.ok && pollRes.status !== 200) {
        throw Error(pollRes.data?.error || `Authorization check failed (${pollRes.status})`);
      }

      if (callbackDone) {
        await sleep(250);
        continue;
      }

      const remaining = Math.max(50, deadline - Date.now());
      const waitMs = Math.min(pollIntervalMs, remaining);
      if (callbackPromise) {
        const result = await Promise.race([
          callbackPromise.then((cb) => ({ kind: "callback", cb })),
          sleep(waitMs).then(() => ({ kind: "tick" })),
        ]);
        if (result.kind === "callback") {
          callbackDone = true;
        }
      } else {
        await sleep(waitMs);
      }
    }

    throw Error("Timed out waiting for browser authorization. Run the command again to retry.");
  } finally {
    await callbackServer?.close();
  }
}
