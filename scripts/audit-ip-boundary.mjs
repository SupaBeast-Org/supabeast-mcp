import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const IGNORED_DIRS = new Set([".git", "node_modules"]);

const FORBIDDEN_PATTERNS = [
  {
    name: "raw pg_stat_statements invocation",
    pattern: /\bpg_stat_statements\s*\(/i,
  },
  {
    name: "internal pg_catalog SQL reference",
    pattern: /\bpg_catalog\./i,
  },
  {
    name: "embedded collector SQL block",
    pattern: /\bBEGIN\s+READ\s+ONLY\s*;[\s\S]{0,200}\bFROM\s+/i,
  },
  {
    name: "internal SUPABEAST_*_KEY variable",
    pattern: /\bSUPABEAST_[A-Z0-9_]+_KEY\b/,
  },
  {
    name: "internal CUSTOMER_SUPABASE_* variable",
    pattern: /\bCUSTOMER_SUPABASE_[A-Z0-9_]+\b/,
  },
  {
    name: "internal GITHUB_* secret variable",
    pattern: /\bGITHUB_(?:APP|CLIENT|WEBHOOK)_[A-Z0-9_]+\b/,
  },
  {
    name: "internal supabase functions endpoint",
    pattern: /\.supabase\.co\/functions\/v1\//i,
  },
  {
    name: "internal artifact registry reference",
    pattern: /us-east1-docker\.pkg\.dev/i,
  },
  {
    name: "credential prefix literal",
    pattern: /\b(?:sk_live|sk_test|ghp|ghs|xoxb)_[A-Za-z0-9_]{10,}/,
  },
];

// SHA-256 digests of private identifiers so internal names never appear in public source.
const FORBIDDEN_TOKEN_HASHES = new Set([
  "ce5207cd4ed001534c820027c01307d6f9709e3b899f96969c8ca07b670f7de2",
  "8b7db22ee12f6da70f1eded3ea5e467a7b52a9613b9e35489f4e43a1d6ff0613",
  "261395e052ac3c7df35c7e298d02a78e699493a13a3531df92dafb8d6e61ae7e",
  "af1fae360ce4cd6979c5949dd6303011269970c2e7ed810486f3b006ee2a3fa2",
  "7b2c03f5e09b1f2e4e52cac87b5c63ab5c2818d05456f45b46f505b0f67b7500",
  "ea99bb0b47445ea91df9cc814a818b0b7d5dfbb658950a29722e4d2d0f4ff1d3",
  "461303ab641d76a2ca38bb971f6a81852061a8559bb266063d77c7c6a8ec8ed5",
  "34db6cc0e27b15fe9412602c05ef64637303ac9e84eacf6dcfbd4539aac4597a",
  "51e8bdad3bab808b518a249e982c0444d72b78212276d4ce86536e3ce40d4d20",
  "205dc1390f39c0b3efa27657447989dcf636fc217e8ae57cc7f0c29c540beb24",
]);

function walkFiles(dir) {
  const collected = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...walkFiles(full));
    } else if (entry.isFile()) {
      collected.push(full);
    }
  }
  return collected;
}

/** Scan repository files and return any IP boundary violations found. */
export function scanIpBoundary(dir = rootDir) {
  const findings = [];
  for (const filePath of walkFiles(dir)) {
    const rel = path.relative(dir, filePath);
    const content = readFileSync(filePath, "utf8");

    for (const rule of FORBIDDEN_PATTERNS) {
      if (rel === path.join("scripts", "audit-ip-boundary.mjs")) continue;
      if (rule.pattern.test(content)) {
        findings.push({ file: rel, reason: rule.name });
      }
    }

    const tokens = content.match(/[a-z0-9_-]{6,}/gi) ?? [];
    for (const token of tokens) {
      const digest = createHash("sha256").update(token.toLowerCase()).digest("hex");
      if (FORBIDDEN_TOKEN_HASHES.has(digest)) {
        findings.push({ file: rel, reason: `forbidden internal identifier (${digest.slice(0, 12)})` });
      }
    }
  }
  return findings;
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const findings = scanIpBoundary(rootDir);
  if (findings.length > 0) {
    for (const item of findings) {
      process.stderr.write(`IP boundary violation in ${item.file}: ${item.reason}\n`);
    }
    process.exitCode = 1;
  } else {
    process.stdout.write("IP boundary audit passed with zero internal references.\n");
  }
}
