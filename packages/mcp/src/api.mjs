import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import { isHeadlessOrRemote, openBrowser, startLoopbackCallbackServer } from "./browser.mjs";

const CLI_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 2_500;
const DEFAULT_FLOW_TIMEOUT_MS = 300_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 5;
const RETRYABLE_POLL_STATUSES = new Set([429, 502, 503, 504, 520, 521, 522, 523, 524]);

function cancelledError() {
  return Object.assign(Error("Cancelled."), { code: "ECANCELLED" });
}

function parseRetryAfterMs(headers) {
  const raw = headers?.get?.("Retry-After") ?? headers?.get?.("retry-after");
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number.parseInt(trimmed, 10);
  return Number.isFinite(seconds) ? seconds * 1_000 : null;
}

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

  const retryAfterMs = parseRetryAfterMs(response.headers);
  let data = null;
  let text = "";
  try {
    if (typeof response.text === "function") {
      const raw = await response.text();
      text = raw ? raw.slice(0, 240).trim() : "";
      if (raw) {
        data = JSON.parse(raw);
      }
    } else if (typeof response.json === "function") {
      data = await response.json();
    }
  } catch {
    data = null;
  }

  return { ok: response.ok, status: response.status, data, text, retryAfterMs };
}

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

/** Listen for Enter (open browser) or Ctrl+C (cancel) on `stdin`, always restoring terminal state. */
export function waitForBrowserTrigger(stdin, signal) {
  if (!stdin || signal?.aborted) {
    return Promise.resolve("aborted");
  }

  return new Promise((resolve) => {
    const useRaw = Boolean(stdin.isTTY && typeof stdin.setRawMode === "function");
    const wasRaw = useRaw ? Boolean(stdin.isRaw) : false;
    let settled = false;

    const cleanup = () => {
      stdin.off?.("data", onData);
      stdin.off?.("end", onEnd);
      signal?.removeEventListener?.("abort", onAbort);
      if (useRaw) {
        try {
          stdin.setRawMode(wasRaw);
        } catch {
          /* Ignore raw mode restoration errors during stream teardown. */
        }
      }
      try {
        stdin.pause?.();
      } catch {
        /* Ignore pause errors on custom stream mocks. */
      }
    };

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = () => finish("aborted");
    const onEnd = () => finish("aborted");
    const onData = (chunk) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (text.includes("\x03")) {
        finish("cancel");
        return;
      }
      if (text.includes("\r") || text.includes("\n")) {
        finish("open");
      }
    };

    if (useRaw) {
      try {
        stdin.setRawMode(true);
      } catch {
        /* Fall back to line-buffered input if raw mode cannot be enabled. */
      }
    }
    try {
      stdin.resume?.();
    } catch {
      /* Ignore resume errors on custom stream mocks. */
    }

    stdin.on("data", onData);
    stdin.once?.("end", onEnd);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function buildStartErrorMessage(appOrigin, startPath, startRes) {
  if (startPath === "/api/cli/auth/start" && (startRes.status === 401 || startRes.status === 404 || !startRes.data)) {
    const detail = startRes.data?.error || (startRes.text && !startRes.text.startsWith("<") ? startRes.text : "");
    return `CLI authentication at ${appOrigin} failed (HTTP ${startRes.status}${detail ? `: ${detail}` : ""}). Confirm ${appOrigin} has CLI onboarding deployed, or pass --url to target another host.`;
  }
  return startRes.data?.error || `Failed to start authorization (${startRes.status})`;
}

/** Run a PKCE-bound browser authorization flow supporting Enter-to-open, copy/paste to any browser, and polling backoff. */
export async function runBrowserFlow(options) {
  const {
    appOrigin,
    startPath,
    pollPath,
    startBody = {},
    token,
    noBrowser = false,
    openImmediately = false,
    interactive = false,
    useCallbackServer = false,
    flowLabel = "continue",
    deviceName = `SupaBeast CLI (${os.hostname()})`,
    stdin = process.stdin,
    stdout,
    env = process.env,
    platform = process.platform,
    fetchImpl = fetch,
    openBrowserImpl = openBrowser,
    startCallbackServerImpl = startLoopbackCallbackServer,
    pollIntervalMs,
    timeoutMs = DEFAULT_FLOW_TIMEOUT_MS,
    json = false,
  } = options;

  const pkce = createPkcePair();
  const state = randomBytes(24).toString("base64url");
  const callbackServer = useCallbackServer && !noBrowser ? await startCallbackServerImpl(state) : null;
  const abortController = new AbortController();
  let cancelled = false;
  let triggerPromise = null;

  const onSigint = () => {
    cancelled = true;
    abortController.abort();
  };
  process.once("SIGINT", onSigint);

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
      throw Error(buildStartErrorMessage(appOrigin, startPath, startRes));
    }

    const { flow_id: flowId, auth_url: authUrl } = startRes.data;
    const serverPollMs =
      typeof startRes.data.poll_interval_ms === "number" && startRes.data.poll_interval_ms > 0
        ? startRes.data.poll_interval_ms
        : DEFAULT_POLL_INTERVAL_MS;
    const basePollIntervalMs = pollIntervalMs ?? serverPollMs;
    const headless = isHeadlessOrRemote({ env, platform });

    if (!json && stdout) {
      stdout.write(`\nTo ${flowLabel}, open this URL in any browser (local or remote):\n\n  ${authUrl}\n\n`);
    }

    let browserOpened = false;
    if (noBrowser || (headless && !openImmediately)) {
      if (!json && stdout) {
        if (!noBrowser && headless) {
          stdout.write(
            "Headless or remote environment detected — waiting for authorization from your browser... (Press Ctrl+C to cancel)\n",
          );
        } else {
          stdout.write("Waiting for authorization in your browser... (Press Ctrl+C to cancel)\n");
        }
      }
    } else if (openImmediately || !interactive) {
      browserOpened = true;
      const launched = await openBrowserImpl(authUrl, { env, platform });
      if (!launched.launched && !json && stdout) {
        stdout.write("Could not open a browser automatically. Open the URL above manually.\n");
      }
    } else {
      if (!json && stdout) {
        stdout.write(
          "Press Enter to open in your default browser, or copy/paste the URL above into another browser.\n" +
            "Waiting for authorization... (Ctrl+C to cancel)\n",
        );
      }
      triggerPromise = waitForBrowserTrigger(stdin, abortController.signal).then(async (outcome) => {
        if (outcome === "cancel") {
          cancelled = true;
          abortController.abort();
          return;
        }
        if (outcome === "open" && !browserOpened && !abortController.signal.aborted) {
          browserOpened = true;
          const launched = await openBrowserImpl(authUrl, { env, platform });
          if (!json && stdout) {
            stdout.write(
              launched.launched
                ? "Opened default browser. Waiting for confirmation...\n"
                : "Could not open a browser automatically. Open the URL above manually.\n",
            );
          }
        }
      });
    }

    const deadline = Date.now() + Math.min(timeoutMs, (startRes.data.expires_in ?? 600) * 1_000);
    const callbackPromise = callbackServer ? callbackServer.waitForCallback(deadline - Date.now()) : null;
    let callbackDone = false;
    let consecutiveErrors = 0;

    while (Date.now() < deadline) {
      if (cancelled) {
        throw cancelledError();
      }

      let pollRes;
      try {
        pollRes = await cliRequest({
          appOrigin,
          path: pollPath,
          method: "POST",
          token,
          fetchImpl,
          body: { flow_id: flowId, code_verifier: pkce.verifier },
        });
      } catch (error) {
        if (cancelled) {
          throw cancelledError();
        }
        consecutiveErrors++;
        if (consecutiveErrors > MAX_CONSECUTIVE_POLL_ERRORS) {
          throw Error(
            error instanceof Error
              ? `Lost connection while waiting for authorization: ${error.message}`
              : "Lost connection while waiting for authorization.",
          );
        }
        const remaining = Math.max(50, deadline - Date.now());
        const backoffMs = Math.min(10_000, basePollIntervalMs * 2 ** (consecutiveErrors - 1));
        await sleep(Math.min(backoffMs, remaining), abortController.signal);
        continue;
      }

      if (cancelled) {
        throw cancelledError();
      }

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
      if (RETRYABLE_POLL_STATUSES.has(pollRes.status)) {
        consecutiveErrors++;
        if (consecutiveErrors > MAX_CONSECUTIVE_POLL_ERRORS) {
          throw Error(pollRes.data?.error || `Authorization check failed (${pollRes.status})`);
        }
        const remaining = Math.max(50, deadline - Date.now());
        const waitMs =
          pollRes.retryAfterMs !== null
            ? Math.min(30_000, pollRes.retryAfterMs)
            : Math.min(10_000, basePollIntervalMs * 2 ** (consecutiveErrors - 1));
        await sleep(Math.min(waitMs, remaining), abortController.signal);
        continue;
      }
      if (!pollRes.ok && pollRes.status !== 200) {
        throw Error(pollRes.data?.error || `Authorization check failed (${pollRes.status})`);
      }

      consecutiveErrors = 0;

      if (callbackDone) {
        await sleep(250, abortController.signal);
        continue;
      }

      const remaining = Math.max(50, deadline - Date.now());
      const waitMs = Math.min(basePollIntervalMs, remaining);
      if (callbackPromise) {
        const result = await Promise.race([
          callbackPromise.then((cb) => ({ kind: "callback", cb })),
          sleep(waitMs, abortController.signal).then(() => ({ kind: "tick" })),
        ]);
        if (result.kind === "callback") {
          callbackDone = true;
        }
      } else {
        await sleep(waitMs, abortController.signal);
      }
    }

    if (cancelled) {
      throw cancelledError();
    }
    throw Error("Timed out waiting for browser authorization. Run the command again to retry.");
  } finally {
    process.off("SIGINT", onSigint);
    abortController.abort();
    await triggerPromise;
    await callbackServer?.close();
  }
}
