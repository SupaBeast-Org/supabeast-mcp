import os from "node:os";
import path from "node:path";
import { inspectLocalState, probeRemoteMcp } from "./check.mjs";
import {
  applyClientConfig,
  detectInstalledClients,
  renderManualSnippets,
  resolveClientTarget,
} from "./clients.mjs";
import {
  buildCursorDeeplink,
  CLIENT_LABELS,
  DEFAULT_MCP_URL,
  PACKAGE_VERSION,
  SUPPORTED_CLIENTS,
  validateMcpUrl,
} from "./constants.mjs";
import { installSkillFiles } from "./skill.mjs";

const USAGE = `SupaBeast Remote MCP & Companion Skill Installer (v${PACKAGE_VERSION})

Usage:
  npx @supabeast/mcp [init|check] [options]
  npx supabeast [init|check] [options]

Options:
  -c, --client <list>   Target clients (claude, cursor, codex, opencode, all)
      --scope <scope>   Config scope: user (default) or project
      --skill-only      Install only SKILL.md without editing MCP config files
      --mcp-only        Configure only Remote MCP without installing SKILL.md
      --check           Verify Remote MCP endpoint reachability and local setup
      --dry-run         Preview planned file changes without writing to disk
      --url <url>       Override Remote MCP URL (default: ${DEFAULT_MCP_URL})
      --json            Emit machine-readable JSON output
  -v, --version         Print version
  -h, --help            Show this help message
`;

function parseClientsFlag(rawValue, set) {
  const parts = rawValue
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw Error("--client requires at least one client name");
  }
  for (const part of parts) {
    if (part === "all") {
      for (const id of SUPPORTED_CLIENTS) set.add(id);
    } else if (SUPPORTED_CLIENTS.includes(part)) {
      set.add(part);
    } else {
      throw Error(
        `Unknown client "${part}". Supported clients: ${SUPPORTED_CLIENTS.join(", ")}, all`,
      );
    }
  }
}

/** Parse CLI argv tokens into normalized options. */
export function parseCliArgs(argv) {
  const opts = {
    command: "init",
    clients: new Set(),
    scope: "user",
    skillOnly: false,
    mcpOnly: false,
    check: false,
    dryRun: false,
    json: false,
    help: false,
    version: false,
    url: DEFAULT_MCP_URL,
  };
  let seenCommand = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--skill-only") {
      opts.skillOnly = true;
    } else if (arg === "--mcp-only") {
      opts.mcpOnly = true;
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "-c" || arg === "--client") {
      const value = argv[++i];
      if (value === undefined) throw Error(`${arg} requires a value`);
      parseClientsFlag(value, opts.clients);
    } else if (arg.startsWith("--client=")) {
      parseClientsFlag(arg.slice("--client=".length), opts.clients);
    } else if (arg === "--scope") {
      const value = argv[++i];
      if (value !== "user" && value !== "project") {
        throw Error("--scope must be 'user' or 'project'");
      }
      opts.scope = value;
    } else if (arg.startsWith("--scope=")) {
      const value = arg.slice("--scope=".length);
      if (value !== "user" && value !== "project") {
        throw Error("--scope must be 'user' or 'project'");
      }
      opts.scope = value;
    } else if (arg === "--url") {
      const value = argv[++i];
      if (value === undefined) throw Error("--url requires a value");
      opts.url = validateMcpUrl(value);
    } else if (arg.startsWith("--url=")) {
      opts.url = validateMcpUrl(arg.slice("--url=".length));
    } else if (arg.startsWith("-")) {
      throw Error(`Unknown option: ${arg}`);
    } else if (!seenCommand && (arg === "init" || arg === "check" || arg === "help")) {
      seenCommand = true;
      opts.command = arg;
      if (arg === "check") opts.check = true;
      if (arg === "help") opts.help = true;
    } else {
      throw Error(`Unexpected argument: ${arg}`);
    }
  }

  if (opts.skillOnly && opts.mcpOnly) {
    throw Error("Cannot combine --skill-only and --mcp-only");
  }

  return opts;
}

function formatStatusLabel(status) {
  if (status.startsWith("would_")) return `would ${status.slice("would_".length)}`;
  return status;
}

function formatCheckText(remote, local) {
  const lines = [`SupaBeast Remote MCP Check (${remote.endpoint})`, ""];
  for (const item of remote.checks) {
    const marker = item.ok ? "[OK]" : "[FAIL]";
    lines.push(`${marker} ${item.label}: ${item.detail}`);
  }
  lines.push("", "Local client configurations:");
  const configured = local.clients.filter((c) => c.configStatus !== "missing");
  if (configured.length === 0) {
    lines.push("  (none configured yet — run `npx @supabeast/mcp` or pass `--client <name>`)");
  } else {
    for (const c of configured) {
      lines.push(`  [${c.configStatus}] ${c.label} (${c.scope}): ${c.configPath}`);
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

function formatInitText(result) {
  const lines = [
    `SupaBeast Remote MCP Setup (${result.dryRun ? "dry run" : "configured"})`,
    `Endpoint: ${result.endpoint}`,
    "",
  ];

  if (result.autoDetectedNone) {
    lines.push(
      "No installed Claude Code, Cursor, Codex CLI, or OpenCode config directory was auto-detected.",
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
      `  Cursor URL:  ${buildCursorDeeplink(result.endpoint)}`,
      `  T3 Code URL: ${snippets.t3}`,
    );
  } else {
    if (result.configs.length > 0) {
      lines.push(`MCP configs (scope: ${result.scope}):`);
      for (const cfg of result.configs) {
        if (cfg.status === "error") {
          lines.push(`  [error] ${cfg.label}: ${cfg.path} (${cfg.reason})`);
        } else {
          lines.push(`  [${formatStatusLabel(cfg.status)}] ${cfg.label}: ${cfg.path}`);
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

  lines.push(
    "Next steps:",
    "  1. Connect your Supabase project at https://app.supabeast.com (if you have not already).",
    "  2. Open or restart your coding agent and complete the browser OAuth sign-in prompt.",
    '  3. Ask your agent: "List my top production hotspots with SupaBeast"',
  );
  if (result.hasErrors) {
    lines.push(
      "",
      "One or more existing config files could not be parsed safely and were left unchanged.",
    );
  }
  return lines.join("\n") + "\n";
}

/** Run the SupaBeast CLI entrypoint with injectable IO/env options and return process exit code. */
export async function runCli(argv = process.argv.slice(2), options = {}) {
  const {
    cwd = process.cwd(),
    homeDir = os.homedir(),
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = fetch,
    pathApi = path,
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

  if (opts.check) {
    const remote = await probeRemoteMcp({ url: opts.url, fetchImpl });
    const local = inspectLocalState({ url: opts.url, homeDir, cwd, env, pathApi });
    if (opts.json) {
      stdout.write(JSON.stringify({ remote, local }, null, 2) + "\n");
    } else {
      stdout.write(formatCheckText(remote, local));
    }
    return remote.ok ? 0 : 1;
  }

  const explicitClients = [...opts.clients];
  const autoDetected =
    explicitClients.length > 0 ? [] : detectInstalledClients({ homeDir, cwd, env, pathApi });
  const targetClients = explicitClients.length > 0 ? explicitClients : autoDetected;
  const autoDetectedNone = explicitClients.length === 0 && autoDetected.length === 0;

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
      const target = resolveClientTarget(clientId, {
        scope: opts.scope,
        homeDir,
        cwd,
        env,
        pathApi,
        url: opts.url,
      });
      if (!opts.skillOnly) {
        configs.push(applyClientConfig(target, { dryRun: opts.dryRun, pathApi }));
      }
      if (!opts.mcpOnly) {
        skillPaths.push(target.skillPath);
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
  };

  if (opts.json) {
    stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    stdout.write(formatInitText(result));
  }

  return hasErrors ? 1 : 0;
}
