import { spawn } from "node:child_process";
import http from "node:http";

const CALLBACK_PAGE_OK = `<!doctype html>
<meta charset="utf-8">
<title>SupaBeast CLI</title>
<body style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:64px auto;padding:0 20px;line-height:1.5">
<h1>Authorization received</h1>
<p>You can close this browser tab and return to your terminal to finish setup.</p>
</body>`;

const CALLBACK_PAGE_ERROR = `<!doctype html>
<meta charset="utf-8">
<title>SupaBeast CLI</title>
<body style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:64px auto;padding:0 20px;line-height:1.5">
<h1>Authorization not completed</h1>
<p>You can close this browser tab and check your terminal.</p>
</body>`;

function isWsl(env = process.env) {
  return Boolean(env?.WSL_DISTRO_NAME?.trim() || env?.WSL_INTEROP?.trim());
}

/** Detect SSH, CI, container, or headless environments without a usable local browser. */
export function isHeadlessOrRemote(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  if (typeof env?.BROWSER === "string" && env.BROWSER.trim().toLowerCase() === "none") {
    return true;
  }
  const remoteFlags = [
    "SSH_CONNECTION",
    "SSH_CLIENT",
    "SSH_TTY",
    "CI",
    "GITHUB_ACTIONS",
    "CODESPACES",
    "CLOUD_SHELL",
  ];
  for (const key of remoteFlags) {
    if (typeof env?.[key] === "string" && env[key].trim()) {
      return true;
    }
  }
  if (platform === "linux") {
    const hasDisplay = Boolean(env?.DISPLAY?.trim() || env?.WAYLAND_DISPLAY?.trim());
    if (!hasDisplay && !isWsl(env)) {
      return true;
    }
  }
  return false;
}

/** Best-effort launch of the system browser (or Windows host browser under WSL) for an auth URL. */
export function openBrowser(url, options = {}) {
  const { platform = process.platform, env = process.env, spawnImpl = spawn } = options;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve({ launched: false });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return Promise.resolve({ launched: false });
  }

  return new Promise((resolve) => {
    let command = "xdg-open";
    let args = [url];
    const spawnOpts = { stdio: "ignore", detached: true };
    if (platform === "darwin") {
      command = "open";
      args = [url];
    } else if (platform === "win32") {
      command = "cmd";
      args = ["/c", "start", "", url];
      spawnOpts.windowsHide = true;
    } else if (
      platform === "linux" &&
      !env?.DISPLAY?.trim() &&
      !env?.WAYLAND_DISPLAY?.trim() &&
      isWsl(env)
    ) {
      command = "cmd.exe";
      args = ["/c", "start", "", url];
      spawnOpts.windowsHide = true;
    }

    try {
      const child = spawnImpl(command, args, spawnOpts);
      let settled = false;
      child.once("error", () => {
        if (!settled) {
          settled = true;
          resolve({ launched: false });
        }
      });
      child.once("spawn", () => {
        if (!settled) {
          settled = true;
          try {
            child.unref();
          } catch {
            /* Ignore unref failures on mocked child processes. */
          }
          resolve({ launched: true });
        }
      });
    } catch {
      resolve({ launched: false });
    }
  });
}

/** Start a loopback HTTP server on `127.0.0.1` to receive an explicit browser callback redirect. */
export async function startLoopbackCallbackServer(expectedState, options = {}) {
  const { host = "127.0.0.1", port = 0 } = options;
  let settled = false;
  let resolveCallback;
  const callbackPromise = new Promise((resolve) => {
    resolveCallback = resolve;
  });

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${host}`);
      if (reqUrl.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const state = reqUrl.searchParams.get("state");
      if (state !== expectedState) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid state parameter.");
        return;
      }
      const status = reqUrl.searchParams.get("status") ?? "ok";
      const flow = reqUrl.searchParams.get("flow") ?? "";
      const error = reqUrl.searchParams.get("error") ?? "";
      const ok = status === "ok";
      res.writeHead(ok ? 200 : 400, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(ok ? CALLBACK_PAGE_OK : CALLBACK_PAGE_ERROR);
      if (!settled) {
        settled = true;
        resolveCallback({ status, flow, error });
      }
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw Error("Failed to bind loopback callback port.");
  }

  return {
    redirectUri: `http://${host}:${address.port}/callback`,
    waitForCallback(timeoutMs = 300_000) {
      let timer;
      return Promise.race([
        callbackPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve({ status: "timeout", flow: "", error: "Timed out waiting for browser authorization." });
            }
          }, timeoutMs);
          timer.unref?.();
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
