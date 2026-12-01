import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Resolve the user configuration directory for SupaBeast CLI credentials. */
export function resolveConfigDir(options = {}) {
  const {
    env = process.env,
    homeDir = os.homedir(),
    platform = process.platform,
    pathApi = path,
  } = options;

  if (platform === "win32" && typeof env?.APPDATA === "string" && env.APPDATA.trim()) {
    return pathApi.join(env.APPDATA.trim(), "supabeast");
  }
  if (typeof env?.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME.trim()) {
    return pathApi.join(env.XDG_CONFIG_HOME.trim(), "supabeast");
  }
  return pathApi.join(homeDir, ".config", "supabeast");
}

/** Resolve the local credentials file path for SupaBeast CLI. */
export function resolveCredentialsPath(options = {}) {
  const { pathApi = path } = options;
  return pathApi.join(resolveConfigDir(options), "credentials.json");
}

function readCredentialsFile(filePath) {
  if (!existsSync(filePath)) return { version: 1, profiles: {} };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      parsed.profiles &&
      typeof parsed.profiles === "object" &&
      !Array.isArray(parsed.profiles)
    ) {
      return { version: 1, profiles: { ...parsed.profiles } };
    }
  } catch {
    /* Treat corrupt credentials file as empty rather than crashing CLI commands. */
  }
  return { version: 1, profiles: {} };
}

function writeCredentialsFile(filePath, payload, pathApi = path) {
  const dir = pathApi.dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(dir, 0o700);
    chmodSync(filePath, 0o600);
  } catch {
    /* Ignore chmod errors on platforms/filesystems without POSIX modes. */
  }
}

/** Load the stored non-expired CLI credential for `origin`, if present. */
export function loadCredential(origin, options = {}) {
  const filePath = resolveCredentialsPath(options);
  const store = readCredentialsFile(filePath);
  const entry = store.profiles[origin];
  if (!entry || typeof entry !== "object" || typeof entry.token !== "string" || !entry.token) {
    return null;
  }
  const now = options.now ?? Date.now();
  if (typeof entry.expiresAt === "number" && entry.expiresAt <= now) {
    return null;
  }
  return entry;
}

/** Persist a CLI credential entry for `origin` with owner-only file permissions. */
export function saveCredential(origin, entry, options = {}) {
  const { pathApi = path } = options;
  const filePath = resolveCredentialsPath(options);
  const store = readCredentialsFile(filePath);
  store.profiles[origin] = {
    token: entry.token,
    expiresAt: entry.expiresAt,
    user: entry.user ?? null,
    workspace: entry.workspace ?? null,
    updatedAt: options.now ?? Date.now(),
  };
  writeCredentialsFile(filePath, store, pathApi);
  return filePath;
}

/** Remove any stored CLI credential for `origin`. */
export function clearCredential(origin, options = {}) {
  const { pathApi = path } = options;
  const filePath = resolveCredentialsPath(options);
  if (!existsSync(filePath)) return false;
  const store = readCredentialsFile(filePath);
  if (!Object.hasOwn(store.profiles, origin)) return false;
  delete store.profiles[origin];
  if (Object.keys(store.profiles).length === 0) {
    rmSync(filePath, { force: true });
  } else {
    writeCredentialsFile(filePath, store, pathApi);
  }
  return true;
}
