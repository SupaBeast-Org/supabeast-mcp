import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cliRequest, runBrowserFlow } from "./api.mjs";
import { openBrowser, startLoopbackCallbackServer } from "./browser.mjs";
import { inspectLocalState, probeRemoteMcp } from "./check.mjs";
import {
  applyClientConfig,
  detectInstalledClients,
  renderManualSnippets,
  resolveClientTarget,
  resolveClientTargets,
} from "./clients.mjs";
import {
  buildCursorDeeplink,
  CLIENT_LABELS,
  DEFAULT_MCP_URL,
  PACKAGE_VERSION,
  SUPPORTED_CLIENTS,
  resolveAppOrigin,
  validateMcpUrl,
} from "./constants.mjs";
import {
  clearCredential,
  loadCredential,
  resolveCredentialsPath,
  saveCredential,
} from "./credentials.mjs";
import { detectLocalProject } from "./local-project.mjs";
import { createTerminalPrompter, isInteractiveTerminal } from "./prompt.mjs";
import { installSkillFiles } from "./skill.mjs";

export {
  DEFAULT_MCP_URL,
  PACKAGE_VERSION,
  SUPPORTED_CLIENTS,
  applyClientConfig,
  detectInstalledClients,
  inspectLocalState,
  probeRemoteMcp,
  renderManualSnippets,
  resolveAppOrigin,
  resolveClientTarget,
  resolveClientTargets,
  validateMcpUrl,
};

const CLOUD_COMMANDS = new Set(["init", "login", "logout", "status", "connect"]);

const USAGE = `SupaBeast Remote MCP & CLI Onboarding (v${PACKAGE_VERSION})

Usage:
  npx @supabeast/mcp [command] [options]
  npx supabeast [command] [options]

Commands:
  init                  Sign in, connect Supabase, link GitHub, and configure local agents (default)
  login                 Sign in to SupaBeast via browser PKCE authorization
  logout                Revoke and clear stored CLI credentials
  status                Show signed-in workspace, Supabase connection, environments, and Remote MCP status
  connect [target]      Connect Supabase (\`supabase\`) or GitHub (\`github\`) to your workspace
  check                 Verify Remote MCP endpoint discovery and local client configs
  help                  Show this help message

Options:
  -c, --client <list>   Target clients (claude, cursor, codex, gemini, antigravity, t3, opencode, all)
  -s, --scope <scope>   Config scope: user (default) or project
      --url <url>       Override Remote MCP URL (default: ${DEFAULT_MCP_URL})
      --setup           Run cloud account/project setup even in non-interactive mode
      --local-only      Configure local coding agents and SKILL.md only (skip cloud login/setup)
      --open            Open the default browser automatically without waiting for Enter
      --no-browser      Print authorization URL instead of launching a browser window
      --project <ref>   Supabase project ref (or name) to connect
      --repo <slug>     GitHub repository (owner/repo) to link
      --branch <name>   Deployed Git branch running against your connected database (default: repo default)
      --root <path>     Optional subdirectory path inside a monorepo (default: repo root)
      --skip-github     Skip optional GitHub App repository connection during init
  -y, --yes             Accept detected defaults without extra confirmation prompts
      --skill-only      Install only SKILL.md without editing MCP config files
      --mcp-only        Configure only Remote MCP without installing SKILL.md
      --check           Verify Remote MCP endpoint reachability and local setup
      --dry-run         Preview planned file changes without writing to disk
      --json            Emit machine-readable JSON output
  -v, --version         Print version
  -h, --help            Show this help message
`;

const CLIENT_ALIASES = {
  "gemini-cli": "gemini",
  agy: "antigravity",
  "t3-code": "t3",
  t3code: "t3",
};

function parseClientsFlag(rawValue, opts) {
  const parts = rawValue
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw Error("--client requires at least one client name");
  }
  for (const part of parts) {
    const normalized = CLIENT_ALIASES[part] ?? part;
    if (normalized === "all") {
      opts.selectedAll = true;
      for (const id of SUPPORTED_CLIENTS) opts.clients.add(id);
    } else if (SUPPORTED_CLIENTS.includes(normalized)) {
      opts.explicitNonAllClients.add(normalized);
      opts.clients.add(normalized);
    } else {
      throw Error(
        `Unknown client "${part}". Supported clients: ${SUPPORTED_CLIENTS.join(", ")}, all`,
      );
    }
  }
}

function readNextValue(argv, index, flagName) {
  const value = argv[index + 1];
  if (value === undefined) {
    throw Error(`${flagName} requires a value`);
  }
  return value;
}

function matchKeyValueFlag(arg, argv, index, names) {
  for (const name of names) {
    if (arg === name) {
      return { matched: true, value: readNextValue(argv, index, name), advance: 1 };
    }
    if (arg.startsWith(`${name}=`)) {
      return { matched: true, value: arg.slice(name.length + 1), advance: 0 };
    }
  }
  return { matched: false };
}

/** Parse CLI argv tokens into normalized options. */
export function parseCliArgs(argv) {
  const opts = {
    command: "init",
    clients: new Set(),
    explicitNonAllClients: new Set(),
    selectedAll: false,
    scope: "user",
    url: DEFAULT_MCP_URL,
    connectTarget: null,
    setup: false,
    localOnly: false,
    open: false,
    noBrowser: false,
    project: null,
    repo: null,
    branch: null,
    fixBranch: null,
    root: null,
    skipGithub: false,
    yes: false,
    skillOnly: false,
    mcpOnly: false,
    check: false,
    dryRun: false,
    json: false,
    help: false,
    version: false,
  };
  let seenCommand = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      opts.version = true;
      continue;
    }
    if (arg === "-y" || arg === "--yes") {
      opts.yes = true;
      continue;
    }
    if (arg === "--skill-only") {
      opts.skillOnly = true;
      continue;
    }
    if (arg === "--mcp-only") {
      opts.mcpOnly = true;
      continue;
    }
    if (arg === "--check") {
      opts.check = true;
      opts.command = "check";
      seenCommand = true;
      continue;
    }
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--setup") {
      opts.setup = true;
      continue;
    }
    if (arg === "--local-only") {
      opts.localOnly = true;
      continue;
    }
    if (arg === "--open") {
      opts.open = true;
      continue;
    }
    if (arg === "--no-browser") {
      opts.noBrowser = true;
      continue;
    }
    if (arg === "--skip-github") {
      opts.skipGithub = true;
      continue;
    }

    const clientFlag = matchKeyValueFlag(arg, argv, i, ["-c", "--client"]);
    if (clientFlag.matched) {
      parseClientsFlag(clientFlag.value, opts);
      i += clientFlag.advance;
      continue;
    }

    const scopeFlag = matchKeyValueFlag(arg, argv, i, ["-s", "--scope"]);
    if (scopeFlag.matched) {
      if (scopeFlag.value !== "user" && scopeFlag.value !== "project") {
        throw Error("--scope must be 'user' or 'project'");
      }
      opts.scope = scopeFlag.value;
      i += scopeFlag.advance;
      continue;
    }

    const urlFlag = matchKeyValueFlag(arg, argv, i, ["--url"]);
    if (urlFlag.matched) {
      opts.url = validateMcpUrl(urlFlag.value);
      i += urlFlag.advance;
      continue;
    }

    const projectFlag = matchKeyValueFlag(arg, argv, i, ["--project"]);
    if (projectFlag.matched) {
      opts.project = projectFlag.value;
      i += projectFlag.advance;
      continue;
    }

    const repoFlag = matchKeyValueFlag(arg, argv, i, ["--repo"]);
    if (repoFlag.matched) {
      opts.repo = repoFlag.value;
      i += repoFlag.advance;
      continue;
    }

    const branchFlag = matchKeyValueFlag(arg, argv, i, ["--branch"]);
    if (branchFlag.matched) {
      opts.branch = branchFlag.value;
      i += branchFlag.advance;
      continue;
    }

    const fixBranchFlag = matchKeyValueFlag(arg, argv, i, ["--fix-branch"]);
    if (fixBranchFlag.matched) {
      opts.fixBranch = fixBranchFlag.value;
      i += fixBranchFlag.advance;
      continue;
    }

    const rootFlag = matchKeyValueFlag(arg, argv, i, ["--root"]);
    if (rootFlag.matched) {
      opts.root = rootFlag.value;
      i += rootFlag.advance;
      continue;
    }

    if (arg.startsWith("-")) {
      throw Error(`Unknown option: ${arg}`);
    }

    if (!seenCommand && (CLOUD_COMMANDS.has(arg) || arg === "check" || arg === "help")) {
      seenCommand = true;
      opts.command = arg;
      if (arg === "check") opts.check = true;
      if (arg === "help") opts.help = true;
      continue;
    }

    if (
      opts.command === "connect" &&
      !opts.connectTarget &&
      (arg === "supabase" || arg === "github")
    ) {
      opts.connectTarget = arg;
      continue;
    }

    throw Error(`Unexpected argument: ${arg}`);
  }

  if (opts.skillOnly && opts.mcpOnly) {
    throw Error("Cannot combine --skill-only and --mcp-only");
  }
  if (opts.setup && opts.localOnly) {
    throw Error("Cannot combine --setup and --local-only");
  }
  if (opts.open && opts.noBrowser) {
    throw Error("Cannot combine --open and --no-browser");
  }

  return opts;
}

function formatStatusLabel(status) {
  if (status.startsWith("would_")) return `would ${status.slice("would_".length)}`;
  return status;
}

function formatCheckText(remote, local, cred) {
  const lines = [`SupaBeast Remote MCP Check (${remote.endpoint})`, ""];
  for (const item of remote.checks) {
    const marker = item.ok ? "[OK]" : "[FAIL]";
    lines.push(`${marker} ${item.label}: ${item.detail}`);
  }
  lines.push("");
  if (cred) {
    const who = cred.user?.github_login ? ` as @${cred.user.github_login}` : "";
    lines.push(`CLI session: signed in${who} (${cred.workspace?.name ?? "Personal"})`);
  } else {
    lines.push("CLI session: not signed in (run `npx supabeast login`)");
  }
  lines.push("", "Local client configurations:");
  const configured = local.clients.filter((c) => c.configStatus !== "missing");
  if (configured.length === 0) {
    lines.push("  (none configured yet — run `npx @supabeast/mcp` or pass `--client <name>`)");
  } else {
    for (const c of configured) {
      const authNote = c.authMode === "bearer" ? ", bearer" : "";
      lines.push(`  [${c.configStatus}${authNote}] ${c.label} (${c.scope}): ${c.configPath}`);
    }
  }
  lines.push("", "Installed SKILL.md paths:");
  const installedSkills = local.skills.filter((s) => s.installed);
  if (installedSkills.length === 0) {
    lines.push("  (none installed yet)");
  } else {
    for (const s of installedSkills) {
      lines.push(`  [installed] ${s.path}`);
    }
  }
  return lines.join("\n") + "\n";
}

function formatGitHubSummary(gh) {
  if (!gh?.repository) return "";
  const branch = gh.branch ?? "main";
  const root = gh.root;
  const rootNote = root ? `, root: ${root}` : "";
  return `${gh.repository} (branch: ${branch}${rootNote})`;
}

function formatInitText(result) {
  const lines = [
    `SupaBeast Remote MCP Setup (${result.dryRun ? "dry run" : "configured"})`,
    `Endpoint: ${result.endpoint}`,
    "",
  ];

  if (result.cloud) {
    lines.push("Cloud workspace:");
    lines.push(
      `  Account:  ${result.cloud.user?.github_login ? `@${result.cloud.user.github_login}` : "signed in"} (${result.cloud.workspace?.name ?? "Personal"})`,
    );
    lines.push(
      `  Supabase: ${result.cloud.supabase.project_name} (${result.cloud.supabase.project_ref}) — Remote MCP: ${result.cloud.supabase.mcp_enabled ? "enabled" : "disabled"}`,
    );
    if (result.cloud.github?.repository) {
      lines.push(`  GitHub:   ${formatGitHubSummary(result.cloud.github)}`);
    } else {
      lines.push("  GitHub:   skipped (link later with `npx supabeast connect github`)");
    }
    lines.push("");
  }

  if (result.autoDetectedNone) {
    lines.push(
      "No installed Claude Code, Cursor, Codex CLI, Gemini CLI, Antigravity, T3 Code, or OpenCode config directory was auto-detected.",
    );
    if (result.skills.length > 0) {
      lines.push("Companion skill:");
      for (const s of result.skills) {
        lines.push(`  [${formatStatusLabel(s.status)}] ${s.path}`);
      }
    }
    const snippets = renderManualSnippets(result.endpoint);
    lines.push(
      "",
      "Connect your client using one of these snippets (or re-run with --client <name>):",
      `  Claude Code: ${snippets.claude}`,
      `  Codex CLI:   ${snippets.codex}`,
      `  Gemini CLI:  ${snippets.gemini}`,
      `  Cursor URL:  ${buildCursorDeeplink(result.endpoint)}`,
      `  T3 Code URL: ${result.endpoint} (or run with --client t3)`,
    );
  } else {
    if (result.configs.length > 0) {
      lines.push(`MCP configs (scope: ${result.scope}):`);
      for (const cfg of result.configs) {
        if (cfg.status === "error") {
          lines.push(`  [error] ${cfg.label}: ${cfg.path} (${cfg.reason})`);
        } else if (cfg.status === "skipped") {
          lines.push(`  [skipped] ${cfg.label}: ${cfg.reason}`);
        } else {
          const authNote = cfg.authMode === "bearer" ? " (30-day Bearer token configured)" : "";
          lines.push(`  [${formatStatusLabel(cfg.status)}] ${cfg.label}: ${cfg.path}${authNote}`);
        }
      }
      lines.push("");
    }
    if (result.skills.length > 0) {
      lines.push(`Companion SKILL.md (scope: ${result.scope}):`);
      for (const s of result.skills) {
        lines.push(`  [${formatStatusLabel(s.status)}] ${s.path}`);
      }
      lines.push("");
    }
    if (result.targets.includes("cursor")) {
      lines.push(`Cursor 1-click install: ${buildCursorDeeplink(result.endpoint)}`, "");
    }
  }

  const activeConfigs = result.configs.filter(
    (c) => c.status !== "skipped" && c.status !== "error",
  );
  const hasBearerConfig = activeConfigs.some((c) => c.authMode === "bearer");
  const hasOAuthConfig = activeConfigs.some((c) => c.authMode !== "bearer");
  const hasUnauthedHeadless = activeConfigs.some(
    (c) => (c.clientId === "t3" || c.clientId === "antigravity") && c.authMode !== "bearer",
  );

  if (result.cloud) {
    if (hasBearerConfig && !hasOAuthConfig) {
      lines.push(
        "Next steps:",
        "  1. Start a new thread/chat in your coding agent (a 30-day read-only Bearer token is configured; revoke anytime at https://app.supabeast.com/connections).",
        '  2. Ask your agent: "List my top production hotspots with SupaBeast"',
      );
    } else if (hasBearerConfig) {
      lines.push(
        "Next steps:",
        "  1. Start a new thread/chat for Bearer-configured agents (T3 Code / Antigravity) and complete the browser OAuth prompt if asked for OAuth agents.",
        '  2. Ask your agent: "List my top production hotspots with SupaBeast"',
      );
    } else {
      lines.push(
        "Next steps:",
        "  1. Open or restart your coding agent and complete the browser OAuth prompt if asked.",
        '  2. Ask your agent: "List my top production hotspots with SupaBeast"',
      );
    }
  } else if (hasUnauthedHeadless) {
    lines.push(
      "Next steps:",
      "  1. Connect your Supabase project at https://app.supabeast.com (if you have not already).",
      "  2. Run `npx @supabeast/mcp` (without --local-only) to auto-provision a 30-day Bearer token for T3 Code / Antigravity, or generate one at https://app.supabeast.com/connections.",
      '  3. Ask your agent: "List my top production hotspots with SupaBeast"',
    );
  } else {
    lines.push(
      "Next steps:",
      "  1. Connect your Supabase project at https://app.supabeast.com (if you have not already).",
      "  2. Open or restart your coding agent and complete the browser OAuth sign-in prompt.",
      '  3. Ask your agent: "List my top production hotspots with SupaBeast"',
    );
  }
  if (result.hasErrors) {
    lines.push(
      "",
      "One or more existing config files could not be parsed safely and were left unchanged.",
    );
  }
  return lines.join("\n") + "\n";
}

function shouldRunCloudSetup(args, interactive) {
  if (args.localOnly || args.mcpOnly || args.skillOnly || args.dryRun) {
    return false;
  }
  if (args.setup || args.project || args.repo || args.skipGithub) {
    return true;
  }
  if (args.json) {
    return false;
  }
  return Boolean(interactive);
}

function buildCredentialOptions(ctx) {
  return {
    env: ctx.env,
    homeDir: ctx.homeDir,
    platform: ctx.platform,
    pathApi: ctx.pathApi,
    now: ctx.now,
  };
}

function buildFlowOptions(ctx, args) {
  return {
    appOrigin: ctx.appOrigin,
    noBrowser: args.noBrowser,
    openImmediately: Boolean(args.open),
    interactive: ctx.interactive,
    stdin: ctx.stdin,
    env: ctx.env,
    platform: ctx.platform,
    fetchImpl: ctx.fetchImpl,
    openBrowserImpl: ctx.openBrowserImpl,
    startCallbackServerImpl: ctx.startCallbackServerImpl,
    stdout: ctx.stdout,
    pollIntervalMs: ctx.pollIntervalMs,
    timeoutMs: ctx.timeoutMs,
    json: args.json,
  };
}

async function fetchStatus(ctx, token) {
  return cliRequest({
    appOrigin: ctx.appOrigin,
    path: "/api/cli/status",
    method: "GET",
    token,
    fetchImpl: ctx.fetchImpl,
  });
}

async function performLogin(ctx, args) {
  const result = await runBrowserFlow({
    ...buildFlowOptions(ctx, args),
    flowLabel: "sign in to SupaBeast",
    startPath: "/api/cli/auth/start",
    pollPath: "/api/cli/auth/poll",
  });
  const payload = result.data;
  const nowMs = ctx.now ?? Date.now();
  const expiresAt =
    typeof payload.expires_in === "number" ? nowMs + payload.expires_in * 1_000 : undefined;
  const credentialsPath = saveCredential(
    ctx.appOrigin,
    {
      token: payload.token,
      expiresAt,
      user: payload.user ?? null,
      workspace: payload.workspace ?? null,
    },
    buildCredentialOptions(ctx),
  );
  return {
    token: payload.token,
    expiresAt,
    user: payload.user ?? null,
    workspace: payload.workspace ?? null,
    credentialsPath,
  };
}

async function ensureAuthenticated(ctx, args, log) {
  const credOpts = buildCredentialOptions(ctx);
  const cred = loadCredential(ctx.appOrigin, credOpts);

  if (cred?.token) {
    const statusRes = await fetchStatus(ctx, cred.token);
    if (statusRes.ok && statusRes.data) {
      return { token: cred.token, statusData: statusRes.data, loggedInNow: false };
    }
    if (statusRes.status === 401) {
      clearCredential(ctx.appOrigin, credOpts);
      log("Stored CLI session expired or was revoked. Starting a new sign-in...");
    } else {
      throw Error(statusRes.data?.error || `Failed to inspect account status (${statusRes.status})`);
    }
  } else {
    log(`Signing in to ${ctx.appOrigin}...`);
  }

  const login = await performLogin(ctx, args);
  const handle = login.user?.github_login ? `@${login.user.github_login}` : "your account";
  const wsName = login.workspace?.name ?? "Personal";
  log(`Signed in as ${handle} (workspace: ${wsName}).`);

  const statusRes = await fetchStatus(ctx, login.token);
  if (!statusRes.ok || !statusRes.data) {
    throw Error(statusRes.data?.error || `Failed to load workspace status (${statusRes.status})`);
  }
  return { token: login.token, statusData: statusRes.data, loggedInNow: true };
}

async function maybeSwitchWorkspace(ctx, token, statusData, args, log) {
  const workspaces = Array.isArray(statusData.workspaces) ? statusData.workspaces : [];
  if (workspaces.length <= 1 || !ctx.interactive || args.yes) {
    return statusData;
  }
  const currentId = statusData.workspace?.id;
  const keepCurrent = await ctx.prompter.confirm(
    `Continue in workspace "${statusData.workspace?.name ?? currentId}"?`,
    true,
  );
  if (keepCurrent) {
    return statusData;
  }
  const items = workspaces.map((ws) => ({
    value: ws.id,
    label: `${ws.name} (${ws.role})`,
    badge: ws.id === currentId ? "current" : undefined,
  }));
  const defaultIdx = Math.max(
    0,
    workspaces.findIndex((ws) => ws.id === currentId),
  );
  const nextTenantId = await ctx.prompter.select("Select a SupaBeast workspace:", items, defaultIdx);
  if (nextTenantId !== currentId) {
    const switchRes = await cliRequest({
      appOrigin: ctx.appOrigin,
      path: "/api/cli/workspace/switch",
      method: "POST",
      token,
      fetchImpl: ctx.fetchImpl,
      body: { tenant_id: nextTenantId },
    });
    if (!switchRes.ok) {
      throw Error(switchRes.data?.error || `Workspace switch failed (${switchRes.status})`);
    }
    const refreshed = await fetchStatus(ctx, token);
    if (!refreshed.ok || !refreshed.data) {
      throw Error(refreshed.data?.error || `Failed to reload status (${refreshed.status})`);
    }
    log(`Switched workspace to ${refreshed.data.workspace?.name ?? nextTenantId}.`);
    return refreshed.data;
  }
  return statusData;
}

async function pickSupabaseProject(projects, ctx, args) {
  if (!Array.isArray(projects) || projects.length === 0) {
    throw Error("No Supabase projects were found in the authorized Supabase account.");
  }

  if (args.project) {
    const needle = args.project.trim();
    const match = projects.find(
      (item) => item.ref === needle || item.name?.toLowerCase() === needle.toLowerCase(),
    );
    if (!match) {
      throw Error(`Supabase project "${args.project}" was not found in the authorized account.`);
    }
    return match;
  }

  const localRef = ctx.local.supabaseProjectRef;
  const localMatch = localRef ? projects.find((item) => item.ref === localRef) : null;
  if (localMatch) {
    if (!ctx.interactive || args.yes) {
      return localMatch;
    }
    const confirmed = await ctx.prompter.confirm(
      `Use local Supabase project ${localMatch.name} (${localMatch.ref})?`,
      true,
    );
    if (confirmed) {
      return localMatch;
    }
  }

  if (projects.length === 1 && (!ctx.interactive || args.yes)) {
    return projects[0];
  }

  if (!ctx.interactive) {
    throw Error(
      `Multiple Supabase projects found (${projects.map((p) => p.ref).join(", ")}). Re-run with --project <ref>.`,
    );
  }

  const defaultIdx = localMatch ? projects.indexOf(localMatch) : 0;
  const selectedRef = await ctx.prompter.select(
    "Select the Supabase project to connect:",
    projects.map((item) => ({
      value: item.ref,
      label: `${item.name} (${item.ref})`,
      badge: item.ref === localRef ? "local" : undefined,
    })),
    Math.max(0, defaultIdx),
  );
  return projects.find((item) => item.ref === selectedRef) ?? projects[0];
}

async function connectSupabaseStep(ctx, token, args, log) {
  log("Starting Supabase authorization...");
  const flow = await runBrowserFlow({
    ...buildFlowOptions(ctx, args),
    token,
    flowLabel: "authorize your Supabase account",
    startPath: "/api/cli/supabase/start",
    pollPath: "/api/cli/supabase/projects",
  });

  const projects = flow.data?.projects ?? [];
  const selected = await pickSupabaseProject(projects, ctx, args);
  log(`Connecting Supabase project ${selected.name} (${selected.ref}) and enabling Remote MCP...`);

  const selectRes = await cliRequest({
    appOrigin: ctx.appOrigin,
    path: "/api/cli/supabase/select",
    method: "POST",
    token,
    fetchImpl: ctx.fetchImpl,
    body: {
      flow_id: flow.flowId,
      code_verifier: flow.verifier,
      project_ref: selected.ref,
      enable_mcp: true,
    },
  });
  if (!selectRes.ok || !selectRes.data) {
    throw Error(selectRes.data?.error || `Failed to connect Supabase project (${selectRes.status})`);
  }

  return selectRes.data;
}

async function ensureMcpEnabled(ctx, token, envObj, log) {
  if (envObj.mcp_enabled) {
    return envObj;
  }
  const enableRes = await cliRequest({
    appOrigin: ctx.appOrigin,
    path: "/api/cli/mcp/enable",
    method: "POST",
    token,
    fetchImpl: ctx.fetchImpl,
    body: { environment_id: envObj.id },
  });
  if (!enableRes.ok || !enableRes.data) {
    throw Error(enableRes.data?.error || `Failed to enable Remote MCP (${enableRes.status})`);
  }
  log(`Enabled Remote MCP for ${envObj.project_name} (${envObj.project_ref}).`);
  return { ...envObj, mcp_enabled: Boolean(enableRes.data.mcp_enabled) };
}

async function pickGitHubRepository(repositories, ctx, args) {
  if (!Array.isArray(repositories) || repositories.length === 0) {
    throw Error(
      "No GitHub repositories are accessible to the SupaBeast GitHub App. Install it on your repository and retry.",
    );
  }

  if (args.repo) {
    const needle = args.repo.trim().toLowerCase();
    const match = repositories.find(
      (item) => item.full_name?.toLowerCase() === needle || String(item.id) === needle,
    );
    if (!match) {
      throw Error(`GitHub repository "${args.repo}" was not found among installed repositories.`);
    }
    return match;
  }

  const localSlug = ctx.local.githubRepository?.toLowerCase();
  const localMatch = localSlug
    ? repositories.find((item) => item.full_name?.toLowerCase() === localSlug)
    : null;
  if (localMatch) {
    if (!ctx.interactive || args.yes) {
      return localMatch;
    }
    const confirmed = await ctx.prompter.confirm(
      `Link local GitHub repository ${localMatch.full_name}?`,
      true,
    );
    if (confirmed) {
      return localMatch;
    }
  }

  if (repositories.length === 1 && (!ctx.interactive || args.yes)) {
    return repositories[0];
  }

  if (!ctx.interactive) {
    throw Error("Multiple GitHub repositories found. Re-run with --repo <owner/repo>.");
  }

  const defaultIdx = localMatch ? repositories.indexOf(localMatch) : 0;
  const selectedId = await ctx.prompter.select(
    "Select a GitHub repository to link:",
    repositories.map((item) => ({
      value: String(item.id),
      label: `${item.full_name} (default: ${item.default_branch})`,
      badge: item.full_name?.toLowerCase() === localSlug ? "local" : undefined,
    })),
    Math.max(0, defaultIdx),
  );
  return repositories.find((item) => String(item.id) === selectedId) ?? repositories[0];
}

function normalizeRootInput(raw) {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || trimmed === "." || trimmed === "/") return "";
  return trimmed;
}

const RETRYABLE_GITHUB_SELECT_STATUSES = new Set([400, 404, 422]);

async function connectGitHubStep(ctx, token, reviewProjectId, args, log, existingRepo = null) {
  if (!reviewProjectId) {
    throw Error(
      "No connected Supabase project environment found. Connect Supabase first with `npx supabeast connect supabase`.",
    );
  }

  log("Starting SupaBeast GitHub App authorization...");
  const flow = await runBrowserFlow({
    ...buildFlowOptions(ctx, args),
    token,
    flowLabel: "authorize the SupaBeast GitHub App",
    startPath: "/api/cli/github/start",
    pollPath: "/api/cli/github/repositories",
    startBody: { review_project_id: reviewProjectId },
  });

  const targetReviewProjectId = flow.data?.review_project_id ?? reviewProjectId;
  const repositories = flow.data?.repositories ?? [];
  const selected = await pickGitHubRepository(repositories, ctx, args);

  const sameExistingRepo =
    Boolean(existingRepo?.repository) &&
    existingRepo.repository.toLowerCase() === selected.full_name?.toLowerCase();

  let branch =
    args.branch ??
    (sameExistingRepo ? existingRepo.branch : null) ??
    selected.default_branch ??
    "main";
  const explicitFixBranch = typeof args.fixBranch === "string" && args.fixBranch.trim()
    ? args.fixBranch.trim()
    : null;
  const explicitRoot = args.root !== null ? normalizeRootInput(args.root) : null;

  const interactiveBranchSetup = Boolean(ctx.interactive && !args.yes);
  if (interactiveBranchSetup && !args.branch) {
    log(
      `\nSupaBeast reads the deployed branch of ${selected.full_name} (read-only) to correlate live queries with your code and enable finding rechecks.\n`,
    );
  }

  const maxAttempts = interactiveBranchSetup ? 3 : 1;
  let retrying = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (interactiveBranchSetup && (!args.branch || retrying)) {
      const enteredBranch = await ctx.prompter.input(
        "Branch deployed to your connected database",
        branch,
      );
      branch = enteredBranch.trim() || branch;
    }

    const selectRes = await cliRequest({
      appOrigin: ctx.appOrigin,
      path: "/api/cli/github/select",
      method: "POST",
      token,
      fetchImpl: ctx.fetchImpl,
      body: {
        flow_id: flow.flowId,
        code_verifier: flow.verifier,
        repository_id: selected.id,
        branch,
        ...(explicitFixBranch ? { fix_branch: explicitFixBranch } : {}),
        ...(explicitRoot ? { root: explicitRoot } : {}),
      },
    });
    if (selectRes.ok && selectRes.data) {
      return {
        review_project_id: targetReviewProjectId,
        ...selectRes.data,
      };
    }

    if (
      interactiveBranchSetup &&
      attempt + 1 < maxAttempts &&
      RETRYABLE_GITHUB_SELECT_STATUSES.has(selectRes.status)
    ) {
      log(
        selectRes.data?.error ||
          `GitHub could not verify branch "${branch}" (${selectRes.status}).`,
      );
      const shouldRetry = await ctx.prompter.confirm(
        "Try a different branch name?",
        true,
      );
      if (shouldRetry) {
        retrying = true;
        continue;
      }
    }

    throw Error(
      selectRes.data?.error || `Failed to link GitHub repository (${selectRes.status})`,
    );
  }

  throw Error("Failed to link GitHub repository.");
}

function findPreferredEnvironment(statusData, args, local) {
  const environments = Array.isArray(statusData.environments) ? statusData.environments : [];
  if (environments.length === 0) return null;
  if (args.project) {
    const match = environments.find(
      (item) =>
        item.project_ref === args.project ||
        item.project_name?.toLowerCase() === args.project.toLowerCase(),
    );
    if (match) return match;
  }
  if (local.supabaseProjectRef) {
    const match = environments.find((item) => item.project_ref === local.supabaseProjectRef);
    if (match) return match;
  }
  if (statusData.connection?.project_ref) {
    const match = environments.find((item) => item.project_ref === statusData.connection.project_ref);
    if (match) return match;
  }
  return environments[0];
}

function renderStatusLines(appOrigin, mcpUrl, statusData, local) {
  const lines = [
    `App Origin: ${appOrigin}`,
    `User: ${statusData.user?.github_login ? `@${statusData.user.github_login}` : statusData.user?.id ?? "unknown"}`,
    `Workspace: ${statusData.workspace?.name ?? "Personal"} (${statusData.workspace?.plan ?? "free"}, ${statusData.workspace?.role ?? "owner"})`,
    `Remote MCP: ${mcpUrl}`,
  ];

  const conn = statusData.connection;
  if (conn?.connected) {
    const stateNote = conn.needs_reconnect ? "needs reconnect" : "connected";
    lines.push(`Supabase: ${conn.project_name ?? conn.project_ref} (${conn.project_ref}) [${stateNote}]`);
  } else {
    lines.push("Supabase: not connected");
  }

  const envs = Array.isArray(statusData.environments) ? statusData.environments : [];
  if (envs.length > 0) {
    lines.push("");
    lines.push("Environments:");
    for (const envObj of envs) {
      const mcp = envObj.mcp_enabled ? "MCP enabled" : "MCP disabled";
      const pg = envObj.postgres_version ? `PG ${envObj.postgres_version}` : "PG unknown";
      const repo = envObj.repository ? formatGitHubSummary(envObj) : "GitHub not linked";
      lines.push(`  - ${envObj.project_name ?? envObj.name} (${envObj.project_ref}) — ${pg}, ${mcp}, ${repo}`);
    }
  }

  if (local.supabaseProjectRef || local.githubRepository) {
    lines.push("");
    lines.push("Detected in current directory:");
    if (local.supabaseProjectRef) {
      lines.push(`  - Supabase ref: ${local.supabaseProjectRef}`);
    }
    if (local.githubRepository) {
      lines.push(
        `  - Git repository: ${local.githubRepository}${local.gitBranch ? ` (${local.gitBranch})` : ""}`,
      );
    }
  }

  return lines;
}

async function mintMcpBearerToken(ctx, authToken, environmentId, clientLabel) {
  const rawHost =
    typeof ctx.hostname === "string"
      ? ctx.hostname
      : typeof os.hostname === "function"
        ? os.hostname()
        : "";
  const cleanHost = rawHost.replace(/[\r\n\0]/g, "").trim().slice(0, 32);
  const clientName = (cleanHost ? `${clientLabel} (${cleanHost})` : clientLabel).slice(0, 80);
  const res = await cliRequest({
    appOrigin: ctx.appOrigin,
    path: "/api/cli/mcp/token",
    method: "POST",
    token: authToken,
    fetchImpl: ctx.fetchImpl,
    body: {
      environment_id: environmentId,
      client_name: clientName,
      replace_existing: true,
    },
  });
  if (!res.ok || !res.data?.token) {
    throw Error(res.data?.error || `Failed to mint MCP connection token (${res.status})`);
  }
  return {
    token: res.data.token,
    expiresAt: res.data.expires_at ?? null,
  };
}

/** Run the SupaBeast CLI entrypoint with injectable IO/env options and return process exit code. */
export async function runCli(argv = process.argv.slice(2), options = {}) {
  const {
    cwd = process.cwd(),
    homeDir = os.homedir(),
    env = process.env,
    platform = process.platform,
    hostname,
    pathApi = path,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = fetch,
    openBrowserImpl = openBrowser,
    startCallbackServerImpl = startLoopbackCallbackServer,
    isInteractiveImpl = isInteractiveTerminal,
    createPrompterImpl = createTerminalPrompter,
    pollIntervalMs,
    timeoutMs,
    now,
  } = options;

  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    stderr.write("Run with --help for usage.\n");
    return 2;
  }

  if (opts.version) {
    stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }
  if (opts.help) {
    stdout.write(USAGE);
    return 0;
  }

  const interactive = Boolean(isInteractiveImpl(stdin, stdout));
  const appOrigin = resolveAppOrigin(opts.url);
  const local = detectLocalProject({ cwd, pathApi });
  const ctx = {
    cwd,
    homeDir,
    env,
    platform,
    hostname,
    pathApi,
    stdin,
    stdout,
    stderr,
    fetchImpl,
    openBrowserImpl,
    startCallbackServerImpl,
    interactive,
    prompter: interactive ? createPrompterImpl({ stdin, stdout }) : null,
    pollIntervalMs,
    timeoutMs,
    now,
    appOrigin,
    local,
  };
  const log = (line) => {
    if (!opts.json) {
      stdout.write(`${line}\n`);
    }
  };

  try {
    if (opts.check) {
      const remote = await probeRemoteMcp({ url: opts.url, fetchImpl });
      const localState = inspectLocalState({ url: opts.url, homeDir, cwd, env, pathApi });
      const cred = loadCredential(appOrigin, buildCredentialOptions(ctx));
      const cloudSession = {
        authenticated: Boolean(cred),
        user: cred?.user ?? null,
        workspace: cred?.workspace ?? null,
      };
      if (opts.json) {
        stdout.write(
          JSON.stringify({ remote, local: localState, cloudSession, project: local }, null, 2) + "\n",
        );
      } else {
        stdout.write(formatCheckText(remote, localState, cred));
      }
      return remote.ok ? 0 : 1;
    }

    if (opts.command === "login") {
      log(`Signing in to ${appOrigin}...`);
      const login = await performLogin(ctx, opts);
      if (opts.json) {
        stdout.write(
          `${JSON.stringify({ ok: true, command: "login", appOrigin, ...login, token: undefined }, null, 2)}\n`,
        );
      } else {
        const handle = login.user?.github_login ? `@${login.user.github_login}` : "your account";
        log(`Signed in as ${handle} (workspace: ${login.workspace?.name ?? "Personal"}).`);
        log(`Credentials saved to ${login.credentialsPath}`);
      }
      return 0;
    }

    if (opts.command === "logout") {
      const credOpts = buildCredentialOptions(ctx);
      const cred = loadCredential(appOrigin, credOpts);
      if (cred?.token) {
        try {
          await cliRequest({
            appOrigin,
            path: "/api/cli/auth/logout",
            method: "POST",
            token: cred.token,
            fetchImpl,
            body: {},
          });
        } catch {
          /* Always clear local credential even if network revocation fails. */
        }
      }
      const cleared = clearCredential(appOrigin, credOpts);
      if (opts.json) {
        stdout.write(`${JSON.stringify({ ok: true, command: "logout", appOrigin, cleared }, null, 2)}\n`);
      } else if (cleared) {
        log(`Signed out of ${appOrigin}.`);
      } else {
        log(`No active CLI session found for ${appOrigin}.`);
      }
      return 0;
    }

    if (opts.command === "status") {
      const credOpts = buildCredentialOptions(ctx);
      const cred = loadCredential(appOrigin, credOpts);
      const credentialsPath = resolveCredentialsPath(credOpts);
      if (!cred?.token) {
        if (opts.json) {
          stdout.write(
            `${JSON.stringify(
              {
                authenticated: false,
                appOrigin,
                mcpUrl: opts.url,
                credentialsPath,
                local,
              },
              null,
              2,
            )}\n`,
          );
        } else {
          log(`Not signed in for ${appOrigin}.`);
          log("Run `npx supabeast login` or `npx supabeast init` to connect your account.");
        }
        return 0;
      }

      const statusRes = await fetchStatus(ctx, cred.token);
      if (statusRes.status === 401) {
        clearCredential(appOrigin, credOpts);
        if (opts.json) {
          stdout.write(
            `${JSON.stringify(
              {
                authenticated: false,
                expired: true,
                appOrigin,
                mcpUrl: opts.url,
                credentialsPath,
                local,
              },
              null,
              2,
            )}\n`,
          );
        } else {
          log("CLI session expired or was revoked. Run `npx supabeast login` to sign in again.");
        }
        return 0;
      }
      if (!statusRes.ok || !statusRes.data) {
        throw Error(statusRes.data?.error || `Failed to load status (${statusRes.status})`);
      }

      if (opts.json) {
        stdout.write(
          `${JSON.stringify(
            {
              authenticated: true,
              appOrigin,
              mcpUrl: opts.url,
              credentialsPath,
              local,
              ...statusRes.data,
            },
            null,
            2,
          )}\n`,
        );
      } else {
        for (const line of renderStatusLines(appOrigin, opts.url, statusRes.data, local)) {
          stdout.write(`${line}\n`);
        }
      }
      return 0;
    }

    if (opts.command === "connect") {
      const target = opts.connectTarget ?? (opts.repo ? "github" : "supabase");
      const auth = await ensureAuthenticated(ctx, opts, log);
      const statusData = await maybeSwitchWorkspace(ctx, auth.token, auth.statusData, opts, log);

      if (target === "supabase") {
        const connected = await connectSupabaseStep(ctx, auth.token, opts, log);
        if (opts.json) {
          stdout.write(`${JSON.stringify({ ok: true, command: "connect", target, ...connected }, null, 2)}\n`);
        } else {
          log(
            `Connected Supabase project ${connected.project_name} (${connected.project_ref}) [PG ${connected.postgres_version ?? "unknown"}, Remote MCP: ${connected.mcp_enabled ? "enabled" : "disabled"}].`,
          );
        }
        return 0;
      }

      const envMatch = findPreferredEnvironment(statusData, opts, local);
      const existingRepo = envMatch?.repository
        ? {
            repository: envMatch.repository,
            branch: envMatch.branch ?? "main",
            fix_branch: envMatch.fix_branch ?? null,
            root: envMatch.root ?? "",
          }
        : null;
      const githubResult = await connectGitHubStep(
        ctx,
        auth.token,
        envMatch?.review_project_id,
        opts,
        log,
        existingRepo,
      );
      if (opts.json) {
        stdout.write(
          `${JSON.stringify({ ok: true, command: "connect", target, ...githubResult }, null, 2)}\n`,
        );
      } else {
        log(`Linked GitHub repository ${formatGitHubSummary(githubResult)} to review project.`);
      }
      return 0;
    }

    // Default command: `init`
    let cloudSummary = null;
    let cloudAuthToken = null;
    let cloudEnvironmentId = null;
    let cloudMcpEnabled = false;
    if (shouldRunCloudSetup(opts, interactive)) {
      log("[1/4] Account sign-in");
      const auth = await ensureAuthenticated(ctx, opts, log);
      const statusData = await maybeSwitchWorkspace(ctx, auth.token, auth.statusData, opts, log);
      cloudAuthToken = auth.token;

      log("\n[2/4] Supabase project & Remote MCP");
      let connectedEnv = findPreferredEnvironment(statusData, opts, local);
      const wantsProjectChange =
        Boolean(opts.project) &&
        connectedEnv?.project_ref !== opts.project &&
        connectedEnv?.project_name?.toLowerCase() !== opts.project.toLowerCase();

      const needsSupabaseConnect =
        !statusData.connection?.connected ||
        Boolean(statusData.connection?.needs_reconnect) ||
        !connectedEnv ||
        wantsProjectChange;

      let supabaseResult = null;
      if (needsSupabaseConnect) {
        supabaseResult = await connectSupabaseStep(ctx, auth.token, opts, log);
      } else if (interactive && !opts.yes && !opts.project) {
        const keepExisting = await ctx.prompter.confirm(
          `Use connected Supabase project ${connectedEnv.project_name} (${connectedEnv.project_ref})?`,
          true,
        );
        if (!keepExisting) {
          supabaseResult = await connectSupabaseStep(ctx, auth.token, opts, log);
        } else {
          connectedEnv = await ensureMcpEnabled(ctx, auth.token, connectedEnv, log);
          supabaseResult = {
            connected: true,
            project_ref: connectedEnv.project_ref,
            project_name: connectedEnv.project_name,
            environment_id: connectedEnv.id,
            review_project_id: connectedEnv.review_project_id,
            postgres_version: connectedEnv.postgres_version,
            mcp_enabled: connectedEnv.mcp_enabled,
            mcp_endpoint: statusData.mcp_endpoint,
          };
        }
      } else {
        connectedEnv = await ensureMcpEnabled(ctx, auth.token, connectedEnv, log);
        supabaseResult = {
          connected: true,
          project_ref: connectedEnv.project_ref,
          project_name: connectedEnv.project_name,
          environment_id: connectedEnv.id,
          review_project_id: connectedEnv.review_project_id,
          postgres_version: connectedEnv.postgres_version,
          mcp_enabled: connectedEnv.mcp_enabled,
          mcp_endpoint: statusData.mcp_endpoint,
        };
      }

      log("\n[3/4] GitHub repository (optional)");
      let githubResult = null;
      const existingRepo =
        !needsSupabaseConnect && connectedEnv?.repository
          ? {
              connected: true,
              review_project_id: connectedEnv.review_project_id,
              repository: connectedEnv.repository,
              branch: connectedEnv.branch ?? "main",
              fix_branch: connectedEnv.fix_branch ?? null,
              root: connectedEnv.root ?? null,
            }
          : null;

      if (opts.skipGithub) {
        githubResult = { skipped: true };
      } else if (opts.repo) {
        githubResult = await connectGitHubStep(
          ctx,
          auth.token,
          supabaseResult.review_project_id,
          opts,
          log,
          existingRepo,
        );
      } else if (existingRepo && (!interactive || opts.yes)) {
        githubResult = existingRepo;
      } else if (interactive) {
        const repoPrompt = existingRepo
          ? `Change linked GitHub repository (currently ${formatGitHubSummary(existingRepo)})?`
          : "Link a GitHub repository now for static code and migration analysis? (optional)";
        const shouldLink = await ctx.prompter.confirm(
          repoPrompt,
          !existingRepo && Boolean(local.githubRepository),
        );
        if (shouldLink) {
          githubResult = await connectGitHubStep(
            ctx,
            auth.token,
            supabaseResult.review_project_id,
            opts,
            log,
            existingRepo,
          );
        } else {
          githubResult = existingRepo ?? { skipped: true };
        }
      } else {
        githubResult = existingRepo ?? { skipped: true };
      }

      cloudAuthToken = auth.token;
      cloudEnvironmentId = supabaseResult?.environment_id ?? null;
      cloudMcpEnabled = Boolean(supabaseResult?.mcp_enabled);

      cloudSummary = {
        appOrigin,
        user: statusData.user,
        workspace: statusData.workspace,
        supabase: supabaseResult,
        github: githubResult,
      };
      log("\n[4/4] Local coding agents & SKILL.md");
    }

    const explicitClients = [...opts.clients];
    const autoDetected =
      explicitClients.length > 0 ? [] : detectInstalledClients({ homeDir, cwd, env, pathApi });
    const targetClients = explicitClients.length > 0 ? explicitClients : autoDetected;
    const autoDetectedNone = explicitClients.length === 0 && autoDetected.length === 0;
    const BEARER_AUTH_CLIENTS = new Set(["antigravity", "t3"]);

    const configs = [];
    const skillPaths = [];

    if (autoDetectedNone) {
      if (!opts.mcpOnly) {
        const defaultSkillPath =
          opts.scope === "project"
            ? pathApi.join(cwd, ".agents", "skills", "supabeast", "SKILL.md")
            : pathApi.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md");
        skillPaths.push(defaultSkillPath);
      }
    } else {
      for (const clientId of targetClients) {
        const discoveredTargets = resolveClientTargets(clientId, {
          scope: opts.scope,
          homeDir,
          cwd,
          env,
          pathApi,
          url: opts.url,
        });

        if (discoveredTargets.length === 0) {
          if (opts.explicitNonAllClients.has(clientId)) {
            const t3UserdataDir =
              typeof env?.T3_USERDATA_DIR === "string" && env.T3_USERDATA_DIR.trim()
                ? env.T3_USERDATA_DIR.trim()
                : pathApi.join(homeDir, ".t3", "userdata");
            configs.push({
              clientId,
              label: CLIENT_LABELS[clientId],
              scope: opts.scope,
              path: pathApi.join(t3UserdataDir, "providers", "antigravity"),
              status: "skipped",
              reason:
                "No T3 Code Antigravity profile found. Open T3 Code with Antigravity once first, then re-run.",
            });
            if (!opts.mcpOnly) {
              skillPaths.push(pathApi.join(homeDir, ".agents", "skills", "supabeast", "SKILL.md"));
            }
          }
          continue;
        }

        let bearerToken;
        if (
          !opts.skillOnly &&
          !opts.dryRun &&
          opts.scope === "user" &&
          BEARER_AUTH_CLIENTS.has(clientId) &&
          cloudAuthToken &&
          cloudEnvironmentId &&
          cloudMcpEnabled
        ) {
          const minted = await mintMcpBearerToken(
            ctx,
            cloudAuthToken,
            cloudEnvironmentId,
            CLIENT_LABELS[clientId],
          );
          bearerToken = minted.token;
        }

        const targets = bearerToken
          ? resolveClientTargets(clientId, {
              scope: opts.scope,
              homeDir,
              cwd,
              env,
              pathApi,
              url: opts.url,
              bearerToken,
            })
          : discoveredTargets;

        for (const target of targets) {
          if (!opts.skillOnly) {
            configs.push(applyClientConfig(target, { dryRun: opts.dryRun, pathApi, platform }));
          }
          if (!opts.mcpOnly) {
            skillPaths.push(target.skillPath);
          }
        }
      }
    }

    const skills = opts.mcpOnly ? [] : installSkillFiles(skillPaths, { dryRun: opts.dryRun, pathApi });
    const hasErrors = configs.some((c) => c.status === "error");

    const result = {
      endpoint: opts.url,
      scope: opts.scope,
      dryRun: opts.dryRun,
      targets: targetClients.map((id) => id),
      targetLabels: targetClients.map((id) => CLIENT_LABELS[id]),
      autoDetectedNone,
      configs,
      skills,
      hasErrors,
      ...(cloudSummary ? { cloud: cloudSummary } : {}),
    };

    if (opts.json) {
      stdout.write(JSON.stringify(result, null, 2) + "\n");
    } else {
      stdout.write(formatInitText(result));
    }

    return hasErrors ? 1 : 0;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      (error.code === "ECANCELLED" || error.code === "ABORT_ERR")
    ) {
      stderr.write("Cancelled.\n");
      return 130;
    }
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isExecutedDirectly()) {
  process.exitCode = await runCli(process.argv.slice(2));
}
