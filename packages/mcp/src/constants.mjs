import { Buffer } from "node:buffer";

export const DEFAULT_MCP_URL = "https://app.supabeast.com/mcp";
export const DEFAULT_APP_ORIGIN = "https://app.supabeast.com";
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource/mcp";
export const AUTH_SERVER_PATH = "/.well-known/oauth-authorization-server";
export const SUPPORTED_CLIENTS = ["claude", "cursor", "codex", "gemini", "antigravity", "t3", "opencode"];
export const PACKAGE_VERSION = "0.2.0";

/** Resolve the SupaBeast web/API origin corresponding to a validated Remote MCP endpoint URL. */
export function resolveAppOrigin(mcpUrl = DEFAULT_MCP_URL) {
  const validated = validateMcpUrl(mcpUrl);
  return new URL(validated).origin;
}

export const CLIENT_LABELS = {
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex CLI",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  t3: "T3 Code (Antigravity)",
  opencode: "OpenCode",
};

/** Build a Cursor 1-click MCP install deeplink for the given Remote MCP URL. */
export function buildCursorDeeplink(mcpUrl = DEFAULT_MCP_URL) {
  const encoded = Buffer.from(JSON.stringify({ url: mcpUrl }), "utf8").toString("base64");
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=supabeast&config=${encodeURIComponent(encoded)}`;
}

/** Validate a Remote MCP endpoint URL, allowing HTTPS or loopback HTTP for local development. */
export function validateMcpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Error(`Invalid MCP URL: ${rawUrl}`);
  }
  const isLoopback =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isLoopback) {
    throw Error(`MCP URL must use https:// (or http://localhost for local testing): ${rawUrl}`);
  }
  return parsed.toString();
}
