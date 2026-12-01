import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const PROJECT_REF_RE = /^[a-z]{20}$/;
const GITHUB_HTTPS_RE = /^https?:\/\/(?:[^@/\s]+@)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const GITHUB_SSH_RE = /^(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const GIT_SECTION_RE = /^\s*\[(.+)\]\s*$/;
const GIT_URL_RE = /^\s*url\s*=\s*(.+?)\s*(?:#.*)?$/;

/** Parse a GitHub `owner/repo` slug from common HTTPS or SSH remote URLs. */
export function parseGitHubRemote(remoteUrl) {
  if (typeof remoteUrl !== "string") return null;
  const trimmed = remoteUrl.trim();
  const match = GITHUB_HTTPS_RE.exec(trimmed) ?? GITHUB_SSH_RE.exec(trimmed);
  return match?.[1] ?? null;
}

function resolveGitDirectories(cwd, pathApi) {
  const dotGit = pathApi.join(cwd, ".git");
  if (!existsSync(dotGit)) return null;
  try {
    const stats = statSync(dotGit);
    if (stats.isDirectory()) {
      return { gitDir: dotGit, commonDir: dotGit };
    }
    if (stats.isFile()) {
      const content = readFileSync(dotGit, "utf8");
      const match = /^gitdir:\s*(.+)$/m.exec(content);
      if (!match?.[1]) return null;
      const gitDir = pathApi.resolve(cwd, match[1].trim());
      const commonDirFile = pathApi.join(gitDir, "commondir");
      const commonDir = existsSync(commonDirFile)
        ? pathApi.resolve(gitDir, readFileSync(commonDirFile, "utf8").trim())
        : gitDir;
      return { gitDir, commonDir };
    }
  } catch {
    return null;
  }
  return null;
}

function parseGitConfigRemotes(configText) {
  const remotes = new Map();
  let currentRemote = null;
  for (const line of configText.split(/\r?\n/)) {
    const section = GIT_SECTION_RE.exec(line);
    if (section) {
      const remoteMatch = /^remote\s+"([^"]+)"$/i.exec(section[1].trim());
      currentRemote = remoteMatch?.[1] ?? null;
      continue;
    }
    if (!currentRemote) continue;
    const urlMatch = GIT_URL_RE.exec(line);
    if (urlMatch?.[1]) {
      remotes.set(currentRemote, urlMatch[1]);
    }
  }
  const preferred = remotes.get("origin") ?? [...remotes.values()][0] ?? null;
  return preferred ? parseGitHubRemote(preferred) : null;
}

function readGitBranch(gitDir, pathApi) {
  const headPath = pathApi.join(gitDir, "HEAD");
  if (!existsSync(headPath)) return null;
  try {
    const raw = readFileSync(headPath, "utf8").trim();
    if (raw.startsWith("ref: refs/heads/")) {
      return raw.slice("ref: refs/heads/".length).trim() || null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Detect local Supabase CLI project ref (`supabase/.temp/project-ref`) and GitHub remote/branch in `cwd`. */
export function detectLocalProject(options = {}) {
  const { cwd = process.cwd(), pathApi = path } = options;

  let supabaseProjectRef = null;
  const refPath = pathApi.join(cwd, "supabase", ".temp", "project-ref");
  if (existsSync(refPath)) {
    try {
      const candidate = readFileSync(refPath, "utf8").trim();
      if (PROJECT_REF_RE.test(candidate)) {
        supabaseProjectRef = candidate;
      }
    } catch {
      supabaseProjectRef = null;
    }
  }

  let githubRepository = null;
  let gitBranch = null;
  const gitDirs = resolveGitDirectories(cwd, pathApi);
  if (gitDirs) {
    gitBranch = readGitBranch(gitDirs.gitDir, pathApi);
    const configPath = pathApi.join(gitDirs.commonDir, "config");
    if (existsSync(configPath)) {
      try {
        githubRepository = parseGitConfigRemotes(readFileSync(configPath, "utf8"));
      } catch {
        githubRepository = null;
      }
    }
  }

  return { supabaseProjectRef, githubRepository, gitBranch };
}
