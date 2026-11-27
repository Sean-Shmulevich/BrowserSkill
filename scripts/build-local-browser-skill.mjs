#!/usr/bin/env node
// Build this checkout's machine-specific browser skill from the bundled package.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const source = fileURLToPath(new URL("../crates/bsk-cli/skill", import.meta.url));
const output = process.argv[2] && resolve(process.argv[2]);

if (!output || process.argv.length !== 3 || output === source || output === repo) {
  process.stderr.write("Usage: node scripts/build-local-browser-skill.mjs <output-directory>\n");
  process.exit(2);
}

function insertOnce(text, anchor, addition) {
  const first = text.indexOf(anchor);
  if (first < 0 || text.indexOf(anchor, first + anchor.length) >= 0) {
    throw new Error(`Expected one skill anchor: ${anchor.trim()}`);
  }
  return text.replace(anchor, `${anchor}${addition}`);
}

cpSync(source, output, { recursive: true, errorOnExist: true, force: false });
const skillPath = resolve(output, "SKILL.md");
let skill = readFileSync(skillPath, "utf8");
skill = insertOnce(
  skill,
  "## Before acting\n\n",
  "- On macOS, if Chrome appears disconnected or no Agent Window opens, use\n" +
    "  AppleScript to check whether Google Chrome is running and how many windows it\n" +
    "  has. Then launch it if stopped, create a window if none exists, or activate an\n" +
    "  existing window. Retry the browser command once.\n",
);
skill = insertOnce(
  skill,
  "## Read and interact\n\n",
  `For goal-directed navigation on this machine, prefer\n` +
    `\`node ${resolve(repo, "scripts/goal-observe.mjs")} --session <id> --goal "<goal>"\`\n` +
    'over `bsk observe`. Add `--context "<task facts>"` when useful. Start with the\n' +
    "focused view; retry with `--tier expanded`, then `--tier full` if needed. Each\n" +
    "call refreshes refs. This sends the goal and short page-action labels to\n" +
    "OpenRouter; use plain `bsk observe` when that disclosure is inappropriate.\n\n",
);
writeFileSync(skillPath, skill);
process.stdout.write(`${output}\n`);
