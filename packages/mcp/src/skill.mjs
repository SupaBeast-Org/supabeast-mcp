import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SKILL_ASSET_URL = new URL("../skills/supabeast/SKILL.md", import.meta.url);

/** Read the bundled SupaBeast SKILL.md markdown shipped inside @supabeast/mcp. */
export function readBundledSkill() {
  return readFileSync(SKILL_ASSET_URL, "utf8");
}

/** Install or preview SKILL.md at one or more target paths, deduplicating shared locations. */
export function installSkillFiles(skillPaths, options = {}) {
  const { dryRun = false, pathApi = path, skillContent = readBundledSkill() } = options;
  const uniquePaths = [...new Set(skillPaths)];
  const results = [];

  for (const skillPath of uniquePaths) {
    const existed = existsSync(skillPath);
    if (existed && readFileSync(skillPath, "utf8") === skillContent) {
      results.push({ path: skillPath, status: "unchanged" });
      continue;
    }

    const action = existed ? "updated" : "created";
    if (!dryRun) {
      mkdirSync(pathApi.dirname(skillPath), { recursive: true });
      writeFileSync(skillPath, skillContent, "utf8");
    }
    results.push({
      path: skillPath,
      status: dryRun ? `would_${action}` : action,
    });
  }

  return results;
}
