# Goal-ranked browser observations

`scripts/goal-observe.mjs` adds three context levels over `bsk observe`. It does
not change BrowserSkill's capture or action handling. Start a normal `bsk`
session, navigate, and supply the user's goal:

```sh
node scripts/goal-observe.mjs --session <id> --goal "find an exhaust for my car"
node scripts/goal-observe.mjs --session <id> --goal "find an exhaust for my car" --tier expanded
node scripts/goal-observe.mjs --session <id> --goal "find an exhaust for my car" --tier full
```

Use `--context "2018 Subaru WRX; prefer street-legal parts"` for task facts known
before browsing. The default `focused` view shows up to 12 high or medium actions
ranked by Jev. `expanded` also shows low actions. `full`
returns the unranked BrowserSkill observation, including non-action text. Each
command captures a fresh observation and new `@eN` refs; act on refs from the
most recent result only. Re-observe after navigation or meaningful page changes.

Focused and expanded views keep the original VOM layer lines, warnings,
indentation, and page order. They include structural ancestors of selected
actions, and label any ancestor action `[context only]`. Selected actions get
`[high]`, `[medium]`, or `[low]`; `@priority` lists their refs in ranked order.
Controls marked `[disabled]` by BrowserSkill are excluded from Jev ranking until
a later observation shows they are enabled.
These views omit unrelated actions and much of the page text, so use `full` if
the needed route is missing. BrowserSkill's `@more observe --cursor ...` means
the source capture was truncated; `@tier-next` means request a broader view.

The wrapper sends the goal, task context, page title, and short action labels
with structural context to OpenRouter's Jev Decisions API. It does not send raw
HTML or the full observation. It reads `OPENROUTER_API_KEY` or, on macOS, the
existing Delica Automation Keychain item. The key is never printed. Jev is used
only for ranking; it does not authorize browser actions. If ranking fails, the
wrapper prints the full observation so browsing can continue.

For a browser-free fixture run, pass `--input <path-to-bsk-observe-json>`. The
default model is `typesafe/jev-1.13`; `--model` overrides it.

## Local measurements

Each invocation appends a JSON record to `.bsk-metrics/goal-observe.jsonl`
(ignored by Git). The record contains no key, goal text, or page text unless
those are put in `--run-id`. It logs
the requested and delivered tier, action counts, Jev labels and request count,
classification time, and the sizes of **all three views from the same capture**.
Token counts use BrowserSkill's existing `ceil(characters / 4)` heuristic; they
are estimates of observation output, not exact model tokens or net API cost.
The Jev request size is logged separately. Use `--run-id <task-id>` to group
multiple observations and tier escalations for one task; otherwise the session
ID is used. A task's deepest requested tier can be computed from these records.
Whether an agent actually completed the task must be recorded separately;
choosing a promising action is not task success.

## Local Codex skill install

This checkout can build the machine-specific browser skill with the concise
macOS Chrome recovery note and the Jev command. The builder copies the repo's
bundled skill references, so the custom install stays in sync with this checkout:

```sh
node scripts/build-local-browser-skill.mjs /private/tmp/browser-skill-local
bsk install-skill --source /private/tmp/browser-skill-local --harness codex --force
```

The installed skill is marked custom, so BrowserSkill will not automatically
replace it during CLI updates. Rebuild and reinstall it after changing the
source skill or this helper.
