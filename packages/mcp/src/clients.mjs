import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLIENT_LABELS, DEFAULT_MCP_URL, SUPPORTED_CLIENTS } from "./constants.mjs";

const CODEX_HEADER_RE = /^\s*\[mcp_servers\.(?:supabeast|"supabeast"|'supabeast')\]\s*(?:#.*)?$/;
const TOML_SECTION_RE = /^\s*\[/;
const TOML_URL_KEY_RE = /^(\s*url\s*=\s*)(.+)$/;
const DOUBLE_QUOTED_RE = /^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/;
const SINGLE_QUOTED_RE = /^'([^']*)'\s*(#.*)?$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function resolveEnvDir(envValue, fallbackParts, pathApi) {
  if (typeof envValue === "string" && envValue.trim()) {
    return envValue.trim();
  }
  return pathApi.join(...fallbackParts);
}

function unescapeTomlBasicString(value) {
  return value.replace(/\\(["\\])/g, "$1");
}

function formatTomlBasicString(value) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function extractTomlString(rhs) {
  const trimmed = rhs.trim();
  const dq = DOUBLE_QUOTED_RE.exec(trimmed);
  if (dq) {
    return { value: unescapeTomlBasicString(dq[1]), comment: dq[2] ?? "" };
  }
  const sq = SINGLE_QUOTED_RE.exec(trimmed);
  if (sq) {
    return { value: sq[1], comment: sq[2] ?? "" };
  }
  return null;
}

function readOptionalUtf8(filePath) {
  if (!existsSync(filePath)) return { existed: false, content: "" };
  return { existed: true, content: readFileSync(filePath, "utf8") };
}

/** Resolve config path, skill path, and entry builder for a coding agent client and scope. */
export function resolveClientTarget(clientId, options = {}) {
  const {
    scope = "user",
    homeDir = os.homedir(),
    cwd = process.cwd(),
    env = process.env,
    pathApi = path,
    url = DEFAULT_MCP_URL,
  } = options;

  if (!SUPPORTED_CLIENTS.includes(clientId)) {
    throw Error(`Unsupported client: ${clientId}`);
  }
  if (scope !== "user" && scope !== "project") {
    throw Error(`Unsupported scope: ${scope}`);
  }

  const isProject = scope === "project";
  const codexHome = resolveEnvDir(env?.CODEX_HOME, [homeDir, ".codex"], pathApi);
  const xdgConfigHome = resolveEnvDir(env?.XDG_CONFIG_HOME, [homeDir, ".config"], pathApi);

  if (clientId === "claude") {
    return {
      clientId,
      label: CLIENT_LABELS[clientId],
      scope,
      format: "json",
      rootKey: "mcpServers",
      urlKey: "url",
      entry: { type: "http", url },
      configPath: isProject
        ? pathApi.join(cwd, ".mcp.json")
        : pathApi.join(homeDir, ".claude.json"),
      skillPath: isProject
        ? pathApi.join(cwd, ".claude", "skills", "supabeast", "SKILL.md")
        : pathApi.join(homeDir, ".claude", "skills", "supabeast", "SKILL.md"),
    };
  }
  if (clientId === "cursor") {
    return {
      clientId,
      label: CLIENT_LABELS[clientId],
      scope,
      format: "json",
      rootKey: "mcpServers",
      urlKey: "url",
      entry: { url },
      configPath: isProject
        ? pathApi.join(cwd, ".cursor", "mcp.json")
        : pathApi.join(homeDir, ".cursor", "mcp.json"),
      skillPath: isProject
        ? pathApi.join(cwd, ".cursor", "skills", "supabeast", "SKILL.md")
        : pathApi.join(homeDir, ".cursor", "skills", "supabeast", "SKILL.md"),
    };
  }
  if (clientId === "codex") {
    return {
      clientId,
      label: CLIENT_LABELS[clientId],
      scope,
      format: "toml",
      urlKey: "url",
      entry: { url },
      configPath: isProject
        ? pathApi.join(cwd, ".codex", "config.toml")
        : pathApi.join(codexHome, "config.toml"),
      skillPath: isProject
        ? pathApi.join(cwd, ".agents", "skills", "supabeast", "SKILL.md")
        : pathApi.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md"),
    };
  }
  if (clientId === "gemini") {
    return {
      clientId,
      label: CLIENT_LABELS[clientId],
      scope,
      format: "json",
      rootKey: "mcpServers",
      urlKey: "httpUrl",
      entry: { httpUrl: url },
      configPath: isProject
        ? pathApi.join(cwd, ".gemini", "settings.json")
        : pathApi.join(homeDir, ".gemini", "settings.json"),
      skillPath: isProject
        ? pathApi.join(cwd, ".gemini", "skills", "supabeast", "SKILL.md")
        : pathApi.join(homeDir, ".gemini", "skills", "supabeast", "SKILL.md"),
    };
  }
  if (clientId === "antigravity") {
    return {
      clientId,
      label: CLIENT_LABELS[clientId],
      scope,
      format: "json",
      rootKey: "mcpServers",
      urlKey: "serverUrl",
      entry: { serverUrl: url },
      configPath: isProject
        ? pathApi.join(cwd, ".agents", "mcp_config.json")
        : pathApi.join(homeDir, ".gemini", "config", "mcp_config.json"),
      skillPath: isProject
        ? pathApi.join(cwd, ".agents", "skills", "supabeast", "SKILL.md")
        : pathApi.join(homeDir, ".gemini", "config", "skills", "supabeast", "SKILL.md"),
    };
  }
  return {
    clientId,
    label: CLIENT_LABELS[clientId],
    scope,
    format: "json",
    rootKey: "mcp",
    urlKey: "url",
    entry: { type: "remote", url },
    configPath: isProject
      ? pathApi.join(cwd, "opencode.json")
      : pathApi.join(xdgConfigHome, "opencode", "opencode.json"),
    skillPath: isProject
      ? pathApi.join(cwd, ".agents", "skills", "supabeast", "SKILL.md")
      : pathApi.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md"),
  };
}

/** Detect coding agent clients present on disk in user home or current workspace. */
export function detectInstalledClients(options = {}) {
  const { homeDir = os.homedir(), cwd = process.cwd(), env = process.env, pathApi = path } = options;
  const codexHome = resolveEnvDir(env?.CODEX_HOME, [homeDir, ".codex"], pathApi);
  const xdgConfigHome = resolveEnvDir(env?.XDG_CONFIG_HOME, [homeDir, ".config"], pathApi);

  const detected = [];
  if (
    existsSync(pathApi.join(homeDir, ".claude.json")) ||
    existsSync(pathApi.join(homeDir, ".claude")) ||
    existsSync(pathApi.join(cwd, ".mcp.json")) ||
    existsSync(pathApi.join(cwd, ".claude"))
  ) {
    detected.push("claude");
  }
  if (existsSync(pathApi.join(homeDir, ".cursor")) || existsSync(pathApi.join(cwd, ".cursor"))) {
    detected.push("cursor");
  }
  if (existsSync(codexHome) || existsSync(pathApi.join(cwd, ".codex"))) {
    detected.push("codex");
  }
  if (
    existsSync(pathApi.join(homeDir, ".gemini", "settings.json")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "oauth_creds.json")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "google_accounts.json")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "mcp-oauth-tokens.json")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "skills")) ||
    existsSync(pathApi.join(cwd, ".gemini"))
  ) {
    detected.push("gemini");
  }
  if (
    existsSync(pathApi.join(homeDir, ".gemini", "config")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "antigravity")) ||
    existsSync(pathApi.join(homeDir, ".gemini", "antigravity-cli")) ||
    existsSync(pathApi.join(cwd, ".agents", "mcp_config.json"))
  ) {
    detected.push("antigravity");
  }
  if (
    existsSync(pathApi.join(xdgConfigHome, "opencode")) ||
    existsSync(pathApi.join(cwd, "opencode.json")) ||
    existsSync(pathApi.join(cwd, ".opencode"))
  ) {
    detected.push("opencode");
  }
  return detected;
}

/** Merge SupaBeast Remote MCP entry into a JSON config string without disturbing unrelated settings. */
export function mergeJsonMcpConfig(rawText, rootKey, desiredEntry, existed = false) {
  let doc = {};
  if (existed && rawText.trim() !== "") {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        reason: "Existing JSON config could not be parsed; leaving file untouched.",
      };
    }
    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        reason: "Existing JSON config root is not an object; leaving file untouched.",
      };
    }
    doc = parsed;
  }

  const currentRoot = doc[rootKey];
  if (currentRoot !== undefined && !isPlainObject(currentRoot)) {
    return {
      ok: false,
      reason: `Expected "${rootKey}" to be a JSON object; leaving file untouched.`,
    };
  }

  const existingSection = currentRoot ?? {};
  const existingEntry = existingSection.supabeast;
  const desiredKeys = Object.keys(desiredEntry);
  if (
    isPlainObject(existingEntry) &&
    Object.keys(existingEntry).length === desiredKeys.length &&
    desiredKeys.every((key) => existingEntry[key] === desiredEntry[key])
  ) {
    return { ok: true, action: "unchanged", content: rawText };
  }

  const eol = rawText.includes("\r\n") ? "\r\n" : "\n";
  const nextDoc = {
    ...doc,
    [rootKey]: {
      ...existingSection,
      supabeast: { ...desiredEntry },
    },
  };
  const content = JSON.stringify(nextDoc, null, 2).replace(/\n/g, eol) + eol;
  return { ok: true, action: existed ? "updated" : "created", content };
}

/** Merge [mcp_servers.supabeast] into Codex config.toml preserving comments and other sections. */
export function mergeCodexTomlConfig(rawText, url, existed = false) {
  const eol = rawText.includes("\r\n") ? "\r\n" : "\n";
  const urlLiteral = formatTomlBasicString(url);

  if (!existed || rawText.trim() === "") {
    return {
      ok: true,
      action: existed ? "updated" : "created",
      content: `[mcp_servers.supabeast]${eol}url = ${urlLiteral}${eol}`,
    };
  }

  const lines = rawText.split(/\r?\n/);
  const headerIdx = lines.findIndex((line) => CODEX_HEADER_RE.test(line));

  if (headerIdx !== -1) {
    let endIdx = lines.length;
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (TOML_SECTION_RE.test(lines[i])) {
        endIdx = i;
        break;
      }
    }

    for (let i = headerIdx + 1; i < endIdx; i++) {
      const keyMatch = TOML_URL_KEY_RE.exec(lines[i]);
      if (!keyMatch) continue;
      const parsed = extractTomlString(keyMatch[2]);
      if (parsed && parsed.value === url) {
        return { ok: true, action: "unchanged", content: rawText };
      }
      const nextLines = [...lines];
      const commentSuffix = parsed?.comment ? ` ${parsed.comment}` : "";
      nextLines[i] = `${keyMatch[1]}${urlLiteral}${commentSuffix}`;
      while (nextLines.length > 0 && nextLines.at(-1) === "") nextLines.pop();
      return { ok: true, action: "updated", content: nextLines.join(eol) + eol };
    }

    const nextLines = [...lines];
    nextLines.splice(headerIdx + 1, 0, `url = ${urlLiteral}`);
    while (nextLines.length > 0 && nextLines.at(-1) === "") nextLines.pop();
    return { ok: true, action: "updated", content: nextLines.join(eol) + eol };
  }

  const nextLines = [...lines];
  while (nextLines.length > 0 && nextLines.at(-1) === "") nextLines.pop();
  nextLines.push("", "[mcp_servers.supabeast]", `url = ${urlLiteral}`);
  return { ok: true, action: "updated", content: nextLines.join(eol) + eol };
}

/** Write or preview Remote MCP configuration for a resolved client target. */
export function applyClientConfig(target, options = {}) {
  const { dryRun = false, pathApi = path } = options;
  const { existed, content: rawText } = readOptionalUtf8(target.configPath);
  const merged =
    target.format === "toml"
      ? mergeCodexTomlConfig(rawText, target.entry.url, existed)
      : mergeJsonMcpConfig(rawText, target.rootKey, target.entry, existed);

  if (!merged.ok) {
    return {
      clientId: target.clientId,
      label: target.label,
      scope: target.scope,
      path: target.configPath,
      status: "error",
      reason: merged.reason,
      manualEntry: target.entry,
    };
  }

  if (!dryRun && merged.action !== "unchanged") {
    mkdirSync(pathApi.dirname(target.configPath), { recursive: true });
    writeFileSync(target.configPath, merged.content, "utf8");
  }

  return {
    clientId: target.clientId,
    label: target.label,
    scope: target.scope,
    path: target.configPath,
    status: dryRun && merged.action !== "unchanged" ? `would_${merged.action}` : merged.action,
  };
}

/** Inspect whether a client config path already references the expected SupaBeast MCP URL. */
export function inspectClientConfig(target) {
  const { existed, content } = readOptionalUtf8(target.configPath);
  if (!existed) {
    return { status: "missing", configuredUrl: null };
  }
  if (target.format === "toml") {
    const lines = content.split(/\r?\n/);
    const headerIdx = lines.findIndex((line) => CODEX_HEADER_RE.test(line));
    if (headerIdx === -1) return { status: "missing", configuredUrl: null };
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (TOML_SECTION_RE.test(lines[i])) break;
      const keyMatch = TOML_URL_KEY_RE.exec(lines[i]);
      if (!keyMatch) continue;
      const parsed = extractTomlString(keyMatch[2]);
      if (!parsed) return { status: "invalid", configuredUrl: null };
      return {
        status: parsed.value === target.entry.url ? "configured" : "outdated",
        configuredUrl: parsed.value,
      };
    }
    return { status: "missing", configuredUrl: null };
  }

  if (content.trim() === "") return { status: "missing", configuredUrl: null };
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { status: "invalid", configuredUrl: null };
  }
  if (!isPlainObject(parsed)) return { status: "invalid", configuredUrl: null };
  const entry = isPlainObject(parsed[target.rootKey]) ? parsed[target.rootKey].supabeast : null;
  if (!isPlainObject(entry)) return { status: "missing", configuredUrl: null };
  const configuredUrl = (() => {
    const urlKey = target.urlKey ?? "url";
    if (typeof entry[urlKey] === "string") return entry[urlKey];
    return typeof entry.url === "string" ? entry.url : null;
  })();
  const desiredKeys = Object.keys(target.entry);
  const matches =
    Object.keys(entry).length === desiredKeys.length &&
    desiredKeys.every((key) => entry[key] === target.entry[key]);
  return { status: matches ? "configured" : "outdated", configuredUrl };
}

/** Render manual Remote MCP setup snippet strings for any client (plus T3 Code). */
export function renderManualSnippets(mcpUrl = DEFAULT_MCP_URL) {
  return {
    claude: `claude mcp add --transport http supabeast ${mcpUrl}`,
    cursor: JSON.stringify({ mcpServers: { supabeast: { url: mcpUrl } } }, null, 2),
    codex: `codex mcp add supabeast --url ${mcpUrl}`,
    gemini: `gemini mcp add --transport http supabeast ${mcpUrl}`,
    antigravity: JSON.stringify({ mcpServers: { supabeast: { serverUrl: mcpUrl } } }, null, 2),
    opencode: JSON.stringify({ mcp: { supabeast: { type: "remote", url: mcpUrl } } }, null, 2),
    t3: mcpUrl,
  };
}
