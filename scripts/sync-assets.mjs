import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const checkOnly = process.argv.includes("--check");

const PAIRS = [
  [
    path.join(rootDir, "skills", "supabeast", "SKILL.md"),
    path.join(rootDir, "packages", "mcp", "skills", "supabeast", "SKILL.md"),
  ],
  [path.join(rootDir, "LICENSE"), path.join(rootDir, "packages", "mcp", "LICENSE")],
  [path.join(rootDir, "LICENSE"), path.join(rootDir, "packages", "cli", "LICENSE")],
];

let drifted = false;

for (const [sourcePath, targetPath] of PAIRS) {
  const sourceText = readFileSync(sourcePath, "utf8");
  const targetText = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : null;

  if (sourceText === targetText) continue;

  const relSource = path.relative(rootDir, sourcePath);
  const relTarget = path.relative(rootDir, targetPath);

  if (checkOnly) {
    process.stderr.write(`Asset drift detected: ${relTarget} does not match ${relSource}\n`);
    drifted = true;
  } else {
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, sourceText, "utf8");
    process.stdout.write(`Synced ${relSource} -> ${relTarget}\n`);
  }
}

if (drifted) {
  process.exitCode = 1;
} else if (checkOnly) {
  process.stdout.write("All mirrored package assets are in sync.\n");
}
