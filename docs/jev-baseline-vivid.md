# Vivid Racing first-step baseline

Goal: find aftermarket wheels for a 2018 Subaru WRX from the Vivid Racing home
page. Success for this first-step check means selecting a link that opens the
wheels category. The same goal was used for the Jev and no-Jev runs. Captures
were fresh, so page contents and action counts differed slightly.

| Run | Agent observation | Approx. observation tokens | First choice | Outcome |
| --- | --- | ---: | --- | --- |
| Jev, `vivid-wrx-wheels-final-2026-09-27` | Focused, 8 of 160 actions | 451 | `Aftermarket Wheels` ranked first | Candidate identified; no click in that run |
| No Jev, `vivid-wrx-wheels-baseline-2026-09-27` | Full, 156 actions | 3,599 | `Aftermarket Wheels` | Clicked; wheels category opened |

The Jev run made 6 classifier requests totaling 17,109 estimated input tokens
and took 761 ms to rank actions. Both token figures use BrowserSkill's
`ceil(characters / 4)` heuristic, not a model tokenizer or billed usage.

The no-Jev session continued into the wheels category. A promotional dialog
was closed, the vehicle year selector was opened, and `2018` was entered. The
session then became unregistered before the result could be observed. BrowserSkill's
daemon log reports `idle session stopped` for this session; a retry session also
expired while idle. The four
raw observations in that exploratory continuation total 32,246 estimated
tokens, but later tool output was capped, so that total is **not** an accurate
measure of text the agent received. There is no completed end-to-end outcome
for either method yet.

Raw local records: `.bsk-metrics/goal-observe.jsonl` (ignored by Git). Compare
completed tasks only after both methods use the same observation cap, task
success check, and action budget.
