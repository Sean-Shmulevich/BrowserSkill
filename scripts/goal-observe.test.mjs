import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyDecisionAnswers,
  buildDecisionRequest,
  buildMetrics,
  parseObservation,
  rankActions,
  renderTier,
} from "./goal-observe.mjs";

const text = [
  "@vom 1",
  "@view 1280x720",
  "L1 page",
  '  RootWebArea "Shop"',
  '    navigation "Top"',
  '      @e1 link "Home"',
  '      @e2 link "Invoices"',
  "    main",
  '      heading "August 2026"',
  '      @e3 button "Download"',
].join("\n");

test("extracts action refs with page context without changing refs", () => {
  const parsed = parseObservation(text);
  assert.equal(parsed.title, "Shop");
  assert.deepEqual(
    parsed.actions.map((action) => action.ref),
    ["@e1", "@e2", "@e3"],
  );
  assert.match(parsed.actions[1].path.join(" > "), /navigation "Top"/);
  assert.match(parsed.actions[2].path.join(" > "), /August 2026/);
});

test("builds one bounded Jev choice per action and renders progressive tiers", () => {
  const parsed = parseObservation(text);
  const request = buildDecisionRequest(
    "download the August invoice",
    "signed in",
    parsed.title,
    parsed.actions,
  );
  assert.equal(request.model, "typesafe/jev-1.13");
  assert.equal(Object.keys(request.questions).length, 3);
  assert.match(request.questions.action_2.instructions, /Download/);
  assert.deepEqual(Object.keys(request.questions.action_2.criteria), [
    "high",
    "medium",
    "low",
    "unrelated",
  ]);

  const privateRequest = buildDecisionRequest("submit", "", "Form", [
    { line: '@e7 textbox "Email" [filled] ="private@example.com"', path: [], ref: "@e7" },
  ]);
  assert.doesNotMatch(JSON.stringify(privateRequest), /private@example\.com/);

  const ranked = applyDecisionAnswers(parsed.actions, {
    action_0: { type: "choice", choice: "unrelated", probabilities: { unrelated: 1 } },
    action_1: { type: "choice", choice: "medium", probabilities: { medium: 1 } },
    action_2: { type: "choice", choice: "high", probabilities: { high: 1 } },
  });
  const focused = renderTier({
    goal: "download the August invoice",
    title: parsed.title,
    ranked,
    tier: "focused",
    rawText: text,
  });
  assert.match(focused, /@priority @e3 @e2/);
  assert.ok(focused.indexOf('@e2 link "Invoices"') < focused.indexOf('@e3 button "Download"'));
  assert.doesNotMatch(focused, /@e1 link/);
  assert.match(focused, /@tier-next expanded or full/);
  const expanded = renderTier({
    goal: "download the August invoice",
    title: parsed.title,
    ranked,
    tier: "expanded",
    rawText: text,
  });
  assert.match(expanded, /@e2 link/);
  assert.doesNotMatch(expanded, /@e1 link/);
  assert.match(
    renderTier({
      goal: "g",
      title: "Shop",
      ranked,
      tier: "focused",
      rawText: text,
      truncated: true,
      nextCursor: "page-2",
    }),
    /source observation truncated.*page-2/,
  );
  assert.equal(renderTier({ goal: "", title: "", ranked, tier: "full", rawText: text }), text);
});

test("rejects missing model answers rather than silently hiding actions", () => {
  assert.throws(
    () => applyDecisionAnswers(parseObservation(text).actions, {}),
    /Invalid Jev answer/,
  );
});

test("ranks multiple API batches without losing action order", async () => {
  const actions = Array.from({ length: 31 }, (_, order) => ({
    ref: `@e${order + 1}`,
    line: `@e${order + 1} button "Item ${order + 1}"`,
    path: ["main"],
    order,
  }));
  const batchSizes = [];
  const fetchImpl = async (_url, options) => {
    const keys = Object.keys(JSON.parse(options.body).questions);
    batchSizes.push(keys.length);
    return {
      ok: true,
      json: async () => ({
        answers: Object.fromEntries(
          keys.map((key) => [key, { type: "choice", choice: "high", probabilities: { high: 1 } }]),
        ),
      }),
    };
  };
  const ranked = await rankActions({
    goal: "find an item",
    title: "Shop",
    actions,
    apiKey: "test",
    fetchImpl,
  });
  assert.deepEqual(batchSizes, [30, 1]);
  assert.equal(ranked[30].ref, "@e31");
});

test("keeps modal layer and occlusion context around selected actions", () => {
  const modalText = [
    "@vom 1",
    "@view 1280x720",
    "@layers 2 focus=L1",
    "L1 modal cover=100%",
    '  dialog "Sign in"',
    '    @e1 textbox "Email" [empty]',
    '    @e2 button "Continue"',
    "L2 page … occluded by L1 (~20 nodes, not actionable)",
    "@warning geometry incomplete",
  ].join("\n");
  const parsed = parseObservation(modalText);
  assert.equal(parsed.actions[1].layer, "L1 modal cover=100%");
  const ranked = applyDecisionAnswers(parsed.actions, {
    action_0: { type: "choice", choice: "unrelated", probabilities: { unrelated: 1 } },
    action_1: { type: "choice", choice: "high", probabilities: { high: 1 } },
  });
  const focused = renderTier({
    goal: "continue sign in",
    title: parsed.title,
    ranked,
    tier: "focused",
    rawText: modalText,
  });
  assert.match(focused, /@layers 2 focus=L1/);
  assert.match(focused, /L1 modal cover=100%/);
  assert.match(focused, /  dialog "Sign in"/);
  assert.match(focused, /    @e2 button "Continue" \[high\]/);
  assert.match(focused, /L2 page … occluded/);
  assert.match(focused, /@warning geometry incomplete/);
  assert.doesNotMatch(focused, /@e1 textbox/);
});

test("marks an included ancestor action as context only", () => {
  const nestedText = [
    "@vom 1",
    "@layers 1 focus=L1",
    "L1 page",
    '  RootWebArea "Shop"',
    '    @e1 button "Categories"',
    '      @e2 link "Wheels"',
  ].join("\n");
  const parsed = parseObservation(nestedText);
  const ranked = applyDecisionAnswers(parsed.actions, {
    action_0: { type: "choice", choice: "unrelated", probabilities: { unrelated: 1 } },
    action_1: { type: "choice", choice: "high", probabilities: { high: 1 } },
  });
  const focused = renderTier({
    goal: "find wheels",
    title: parsed.title,
    ranked,
    tier: "focused",
    rawText: nestedText,
  });
  assert.match(focused, /@e1 button "Categories" \[context only\]/);
  assert.match(focused, /@e2 link "Wheels" \[high\]/);
  assert.match(focused, /@priority @e2\n/);
});

test("focused excludes low actions while expanded includes them", () => {
  const parsed = parseObservation(text);
  const ranked = applyDecisionAnswers(parsed.actions, {
    action_0: { type: "choice", choice: "low", probabilities: { low: 1 } },
    action_1: { type: "choice", choice: "medium", probabilities: { medium: 1 } },
    action_2: { type: "choice", choice: "high", probabilities: { high: 1 } },
  });
  const common = { goal: "download invoice", title: parsed.title, ranked, rawText: text };
  assert.doesNotMatch(renderTier({ ...common, tier: "focused" }), /@e1 link/);
  assert.match(renderTier({ ...common, tier: "expanded" }), /@e1 link "Home" \[low\]/);
});

test("detects disabled controls for the deterministic eligibility gate", () => {
  const parsed = parseObservation(
    'L1 page\n  @e1 textbox "Year" [empty]\n  @e2 textbox "Make" [disabled] [empty]',
  );
  assert.deepEqual(
    parsed.actions.map((action) => action.disabled),
    [false, true],
  );
});

test("measures all tiers against one observation without storing goal text", () => {
  const actions = parseObservation(text).actions;
  const ranked = applyDecisionAnswers(actions, {
    action_0: { type: "choice", choice: "unrelated", probabilities: { unrelated: 1 } },
    action_1: { type: "choice", choice: "medium", probabilities: { medium: 1 } },
    action_2: { type: "choice", choice: "high", probabilities: { high: 1 } },
  });
  const goal = "download the August invoice";
  const outputs = Object.fromEntries(
    ["focused", "expanded"].map((tier) => [
      tier,
      renderTier({ goal, title: "Shop", ranked, tier, rawText: text }),
    ]),
  );
  const metric = buildMetrics({
    args: { goal, tier: "focused", "run-id": "sample" },
    observation: { text },
    actions,
    ranked,
    outputs,
    rankStatus: "success",
    rankMs: 12,
    stats: { requests: 1, requestChars: 400 },
  });
  assert.equal(metric.run_id, "sample");
  assert.equal(metric.tiers.full.estimated_tokens, Math.ceil(text.length / 4));
  assert.equal(metric.tiers.focused.estimated_tokens, Math.ceil(outputs.focused.length / 4));
  assert.equal(metric.tiers.focused.shown_actions, 2);
  assert.equal(
    metric.savings_estimated_tokens.focused,
    metric.tiers.full.estimated_tokens - metric.tiers.focused.estimated_tokens,
  );
  assert.equal(metric.classifier.request_estimated_tokens, 100);
  assert.doesNotMatch(JSON.stringify(metric), /download the August invoice/);
});
