#!/usr/bin/env node
// Goal-ranked views over an existing BrowserSkill observation.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MODEL = "typesafe/jev-1.13";
const ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
const METRICS_PATH = fileURLToPath(new URL("../.bsk-metrics/goal-observe.jsonl", import.meta.url));
const TIERS = new Set(["focused", "expanded", "full"]);
const LABELS = ["high", "medium", "low", "unrelated"];
const CRITERIA = {
  high: "Direct next step to goal.",
  medium: "Plausible path to goal.",
  low: "Weak path to goal.",
  unrelated: "No plausible path.",
};

function short(value, length = 120) {
  return value.replace(/\s+/g, " ").trim().slice(0, length);
}

function modelText(value) {
  return value.replace(/\s=\"(?:\\.|[^\"])*\"/g, " [value omitted]");
}

export function parseObservation(text) {
  const lines = text.split("\n");
  const title = lines.find((line) => /^\s*RootWebArea\b/.test(line))?.match(/"([^"]*)"/)?.[1] ?? "";
  const ancestors = [];
  let heading;
  let layer = "";
  const actions = [];
  for (const [sourceIndex, line] of lines.entries()) {
    if (/^L\d+\s/.test(line)) {
      layer = line;
      ancestors.length = 0;
      heading = undefined;
      continue;
    }
    const match = /^(\s*)(@e\d+)\s+(.+)$/.exec(line);
    const structural =
      /^(\s*)(?:RootWebArea|WebArea|Iframe|main|navigation|section|sectionheader|form|dialog|alertdialog|heading|list|listitem|region|group|article|table|row|cell|search)\b.*$/.exec(
        line,
      );
    if (!match && !structural) continue;
    const indent = (match ?? structural)[1].length;
    while (ancestors.length && ancestors.at(-1).indent >= indent) ancestors.pop();
    if (structural) {
      const value = short(structural[0].trim(), 100);
      if (/^heading\b/.test(value)) heading = { indent, value, sourceIndex };
      else if (heading && indent <= heading.indent && !/^(list|listitem)\b/.test(value))
        heading = undefined;
      if (!/^listitem$/.test(value) && value !== "main") ancestors.push({ indent, value });
      continue;
    }
    const label = short(match[3], 180);
    const path = ancestors
      .map((item) => item.value)
      .filter((item) => !item.startsWith("RootWebArea"));
    if (heading && indent >= heading.indent && !path.includes(heading.value))
      path.push(heading.value);
    actions.push({
      ref: match[2],
      line: line.trim(),
      label,
      path: path.slice(-3),
      order: actions.length,
      sourceIndex,
      indent,
      layer,
      headingIndex: heading?.sourceIndex,
      disabled: /\[disabled\]/i.test(line),
    });
  }
  return { title, actions };
}

export function buildDecisionRequest(goal, context, title, actions, model = MODEL) {
  const questions = Object.fromEntries(
    actions.map((action, index) => [
      `action_${index}`,
      {
        type: "choice",
        instructions: `Goal relevance of action ${short(modelText(action.line), 150)}; context ${short(modelText(action.path.join(" > ") || title), 140)}; layer ${short(action.layer || "unknown", 50)}.`,
        criteria: CRITERIA,
      },
    ]),
  );
  return {
    model,
    state: { goal, task_context: context || "", page_title: title },
    questions,
  };
}

export function applyDecisionAnswers(actions, answers) {
  return actions.map((action, index) => {
    const answer = answers?.[`action_${index}`];
    if (answer?.type !== "choice" || !LABELS.includes(answer.choice)) {
      throw new Error(`Invalid Jev answer for action_${index}`);
    }
    const probabilities = answer.probabilities ?? {};
    const score = LABELS.reduce((sum, label, rank) => {
      const probability = Number(probabilities[label]);
      return sum + (Number.isFinite(probability) ? probability * (3 - rank) : 0);
    }, 0);
    return { ...action, relevance: answer.choice, score };
  });
}

export async function rankActions({
  goal,
  context = "",
  title,
  actions,
  model = MODEL,
  apiKey,
  fetchImpl = fetch,
  stats,
}) {
  const batches = [];
  for (let start = 0; start < actions.length; start += 30) {
    batches.push(actions.slice(start, start + 30));
  }
  const ranked = [];
  for (let start = 0; start < batches.length; start += 3) {
    const group = await Promise.all(
      batches.slice(start, start + 3).map(async (batch) => {
        const requestText = JSON.stringify(
          buildDecisionRequest(goal, context, title, batch, model),
        );
        if (stats) {
          stats.requests += 1;
          stats.requestChars += requestText.length;
        }
        const response = await fetchImpl(ENDPOINT, {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: requestText,
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) throw new Error(`Jev request failed (HTTP ${response.status})`);
        const body = await response.json();
        return applyDecisionAnswers(batch, body.answers);
      }),
    );
    ranked.push(...group.flat());
  }
  return ranked;
}

function leadingSpaces(line) {
  return /^ */.exec(line)?.[0].length ?? 0;
}

function structuralExcerpt(rawText, actions) {
  const lines = rawText.split("\n");
  const selected = new Map(actions.map((action) => [action.sourceIndex, action]));
  const included = new Set();
  for (const [index, line] of lines.entries()) {
    if (/^(?:@vom|@view|@layers|@warning|@more|@context|L\d+\s)/.test(line)) {
      included.add(index);
    }
  }
  for (const action of actions) {
    const index = action.sourceIndex;
    if (!Number.isInteger(index)) continue;
    included.add(index);
    if (Number.isInteger(action.headingIndex)) included.add(action.headingIndex);
    let depth = leadingSpaces(lines[index]);
    for (let parent = index - 1; parent >= 0 && depth > 0; parent--) {
      const line = lines[parent];
      if (/^L\d+\s/.test(line)) break;
      if (!line.trim() || leadingSpaces(line) >= depth) continue;
      included.add(parent);
      depth = leadingSpaces(line);
    }
    let children = 0;
    for (let child = index + 1; child < lines.length && children < 2; child++) {
      const line = lines[child];
      if (!line.trim() || leadingSpaces(line) <= action.indent) break;
      if (/^\s*@e\d+\s/.test(line)) continue;
      included.add(child);
      children++;
    }
  }
  return [...included]
    .sort((a, b) => a - b)
    .map((index) => {
      const action = selected.get(index);
      if (action) return `${lines[index]} [${action.relevance}]`;
      if (/^\s*@e\d+\s/.test(lines[index])) return `${lines[index]} [context only]`;
      return lines[index];
    });
}

export function renderTier({ goal, title, ranked, tier, rawText, truncated = false, nextCursor }) {
  if (tier === "full") return rawText;
  const relevant = ranked.filter((action) => action.relevance !== "unrelated");
  const candidates =
    tier === "focused"
      ? relevant.filter((action) => action.relevance === "high" || action.relevance === "medium")
      : relevant;
  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.order - b.order);
  const shown = tier === "focused" ? sorted.slice(0, 12) : sorted;
  const lines = [
    `@goal ${JSON.stringify(goal)}`,
    `@page ${JSON.stringify(title)}`,
    `@tier ${tier} showing=${shown.length} actions=${ranked.length}`,
    `@priority ${shown.map((action) => action.ref).join(" ")}`,
  ];
  lines.push(...structuralExcerpt(rawText, shown));
  if (truncated) {
    lines.push(
      `@warning source observation truncated; ranking covers only captured actions${nextCursor ? `; continue with bsk observe --cursor ${nextCursor}` : ""}`,
    );
  }
  if (tier === "focused")
    lines.push("@tier-next expanded or full (fresh observation; refs change)");
  if (tier === "expanded") lines.push("@tier-next full (fresh observation; refs change)");
  return lines.join("\n");
}

export function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function outputSize(text, shownActions) {
  return {
    characters: text.length,
    estimated_tokens: estimateTokens(text),
    shown_actions: shownActions,
  };
}

export function buildMetrics({
  args,
  observation,
  actions,
  ranked,
  outputs,
  rankStatus,
  rankMs,
  stats,
}) {
  const full = outputSize(observation.text, actions.length);
  const tierSizes = { full };
  for (const tier of ["focused", "expanded"]) {
    if (outputs[tier] === undefined) continue;
    const shownActions =
      tier === "focused"
        ? Math.min(
            12,
            ranked.filter((action) => action.relevance === "high" || action.relevance === "medium")
              .length,
          )
        : ranked.filter((action) => action.relevance !== "unrelated").length;
    tierSizes[tier] = outputSize(outputs[tier], shownActions);
  }
  const labels = Object.fromEntries(
    LABELS.map((label) => [label, ranked.filter((action) => action.relevance === label).length]),
  );
  return {
    schema_version: 1,
    recorded_at: new Date().toISOString(),
    run_id: args["run-id"] ?? args.session ?? null,
    goal_sha256: createHash("sha256").update(args.goal).digest("hex"),
    source: args.input ? "input" : "session",
    requested_tier: args.tier,
    delivered_tier: rankStatus === "success" ? args.tier : "full",
    rank_status: rankStatus,
    model: rankStatus === "success" ? (args.model ?? MODEL) : null,
    source_truncated: observation.truncated === true,
    observation_actions: actions.length,
    classified_actions: rankStatus === "success" ? ranked.length : null,
    labels: rankStatus === "success" ? labels : null,
    classifier: {
      requests: stats.requests,
      request_characters: stats.requestChars,
      request_estimated_tokens: Math.ceil(stats.requestChars / 4),
      elapsed_ms: rankMs,
    },
    tiers: tierSizes,
    savings_estimated_tokens: Object.fromEntries(
      ["focused", "expanded"]
        .filter((tier) => tierSizes[tier])
        .map((tier) => [tier, full.estimated_tokens - tierSizes[tier].estimated_tokens]),
    ),
  };
}

function writeMetrics(metric) {
  mkdirSync(dirname(METRICS_PATH), { recursive: true, mode: 0o700 });
  appendFileSync(METRICS_PATH, `${JSON.stringify(metric)}\n`, { mode: 0o600 });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (
      !["--session", "--goal", "--context", "--tier", "--input", "--model", "--run-id"].includes(
        key,
      ) ||
      !argv[i + 1]
    ) {
      throw new Error(`Unknown or incomplete argument: ${key}`);
    }
    args[key.slice(2)] = argv[++i];
  }
  if (!args.goal?.trim()) throw new Error("--goal is required");
  if (!args.session && !args.input) throw new Error("--session or --input is required");
  args.tier ??= "focused";
  if (!TIERS.has(args.tier)) throw new Error("--tier must be focused, expanded, or full");
  return args;
}

function apiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (process.platform !== "darwin") throw new Error("OPENROUTER_API_KEY is required");
  return execFileSync(
    "security",
    ["find-generic-password", "-w", "-s", "com.delicaautomation.openrouter", "-a", "openrouter"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 },
  ).trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const observation = args.input
    ? JSON.parse(readFileSync(args.input, "utf8"))
    : JSON.parse(
        execFileSync("bsk", ["observe", "--session", args.session, "--json"], {
          encoding: "utf8",
          maxBuffer: 20 * 1024 * 1024,
          timeout: 60_000,
        }),
      );
  if (typeof observation.text !== "string") throw new Error("Expected bsk observe JSON with text");
  const { title, actions } = parseObservation(observation.text);
  const eligibleActions = actions.filter((action) => !action.disabled);
  const stats = { requests: 0, requestChars: 0 };
  const record = (ranked, outputs, rankStatus, rankMs = 0) => {
    try {
      writeMetrics(
        buildMetrics({ args, observation, actions, ranked, outputs, rankStatus, rankMs, stats }),
      );
    } catch (error) {
      process.stderr.write(`Metrics write unavailable: ${error.message}\n`);
    }
  };
  if (args.tier === "full") {
    record([], {}, "skipped");
    process.stdout.write(`${observation.text}\n`);
    return;
  }
  if (!eligibleActions.length) {
    record([], {}, "no_actions");
    process.stdout.write(`${observation.text}\n`);
    return;
  }
  const rankStart = performance.now();
  try {
    const ranked = await rankActions({
      goal: args.goal,
      context: args.context,
      title,
      actions: eligibleActions,
      model: args.model,
      apiKey: apiKey(),
      stats,
    });
    const outputs = Object.fromEntries(
      ["focused", "expanded"].map((tier) => [
        tier,
        renderTier({
          goal: args.goal,
          title,
          ranked,
          tier,
          rawText: observation.text,
          truncated: observation.truncated === true,
          nextCursor: observation.next_cursor,
        }),
      ]),
    );
    record(ranked, outputs, "success", Math.round(performance.now() - rankStart));
    process.stdout.write(`${outputs[args.tier]}\n`);
  } catch (error) {
    record([], {}, "error", Math.round(performance.now() - rankStart));
    process.stderr.write(`Jev ranking unavailable: ${error.message}; showing full observation.\n`);
    process.stdout.write(`${observation.text}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
