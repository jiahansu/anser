// Which runs keep their videos: the newest KEPT_RUNS whole ones, and whatever is newer than the oldest of those.
// Reports, logs and pictures of older runs stay.
import fs from "node:fs";
import path from "node:path";

export const KEPT_RUNS = 3;

/** Every major item was asked for and had its turn: neither `--only` nor a run that was stopped. */
function whole(runDir) {
  const report = path.join(runDir, "report.md");
  if (!fs.existsSync(report)) return false;
  const text = fs.readFileSync(report, "utf8");
  return text.includes("- **Scope:** all major items;") && !/\(this major item (never started|has not run yet)\)/.test(text);
}

/** The videos to remove below `root` (e2e_test/); the names of the folders begin with their UTC time. */
export function oldVideos(root, keep = KEPT_RUNS) {
  const runs = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{8}T\d{6}Z_/.test(entry.name))
    .map((entry) => entry.name).sort().reverse();
  const oldestKept = runs.filter((name) => whole(path.join(root, name)))[keep - 1];
  if (!oldestKept) return [];
  return runs.filter((name) => name < oldestKept).flatMap((name) =>
    fs.readdirSync(path.join(root, name)).filter((file) => /\.(mp4|webm)$/.test(file)).map((file) => path.join(root, name, file)));
}
