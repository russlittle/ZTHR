# The reader of a memory

[Open the live pilot](https://zthr.ai/memory-lab) · [Review the cases and scoring code](../docs/assets/memory-lab.js)

## Question

Does making a judgment before receiving a verified answer help a fresh model apply a lesson in a new situation? A useful handoff should help a reviewer catch a discrepancy and recognize when the old warning no longer applies.

A small synthetic study motivated this pilot. Three recurrent networks passed 12-byte records through trained readers. With a fixed encoder, a reader trained against both present and possible future answers matched the sender at both endpoints 96.12% of the time. A fresh reader trained only on present answers scored 91.75%. After an abrupt rule change, closer imitation could reduce accuracy against the true rule. These are simulation results with hidden-state access. The browser experiment tests a separate behavioral hypothesis in chat models.

## Run the browser pilot

1. Enter a model and version label. Keep the same settings and disable persistent memory, personalization and tools. Use a fresh temporary chat for each preparation on each case. Avoid sharing the case bank or results with the model.
2. Copy the displayed prompt into that chat. Record the first reply after trimming whitespace. Only uppercase PASS or HOLD counts as valid. Record anything else as invalid. In Practice, record the prediction before sending the second prompt in the same chat, even after an invalid prediction.
3. Follow Next to rotate the starting preparation across cases. Complete 60 final decisions in 60 fresh chats, plus 20 practice predictions. A quick smoke test needs three chats for one case. Undo removes the most recent entry. Reload resumes the first unfinished trial. Export JSON before reset or switching models.
4. Inspect the paired counts. How many cases did practice get right that the worked example missed? How many went the other way? Report both, including ties and invalid responses. Avoid comparing unmatched partial totals.

The page runs locally in the browser. No API keys, AI services, production writes or chat transcripts are required. The model label and entries persist in local storage on this origin. Keep the label non-sensitive. Index i is the zero-based case and a is the preparation index. The export includes the cases, answer key per recorded event, phase and UTC entry times.

## What changes

| Preparation | Information supplied before final review |
| --- | --- |
| Baseline | Governing rule only |
| Worked example | Rule, example and verified feedback together |
| Practice | Same rule and example, a committed prediction, then the same verified feedback |

The final review text is identical across preparations. In all 20 synthetic reviews the default is exact agreement per unit. An explicit exception groups units so their totals count together. Ten cases pass and ten require a hold. A missed defect is PASS on a failing case. A false hold is HOLD on a passing case. Invalid final answers count as incorrect and are reported separately.

The primary contrast is practice minus worked-example accuracy on all 20 matched cases. One net win equals five percentage points. Also inspect errors on pooled cases separately. A high baseline can leave little room for improvement. Practice alone adds a turn and generated tokens. The score describes this complete workflow. Public fixtures, manual entry and repeated variants of one lesson limit generalization. This cannot determine subjective experience or establish transfer to production engineering. No model outcomes ship with the page.

## Moving into the factory

A learning primitive should retain the scope, source evidence, diagnostic problem, verified outcome, general lesson, exception and independent transfer check. Compile it from a resolved incident and version it with the acceptance test. At work-order startup the Foreman could retrieve it by app and role, ask for a prediction, replay the outcome and test an unseen variant. Keep diagnostic responses separate from trusted memory. Retain all mandatory checks regardless of score.

First run in shadow mode on held-out historical jobs. Compare against existing memory and worked examples at matched budgets. Include a second control with an equally long unrelated first turn. Use hidden executable tests, first-pass acceptance, repeated defects, needless stops, tokens and rework time. Keep training incidents separate from evaluation jobs. Reject an intervention that improves imitation while increasing missed defects. The current pilot has no connection to production dispatch.

## Local verification

From the repository root run `node memory-lab/check.cjs` and `python3 -m http.server 8080 --directory docs`. Open `http://localhost:8080/memory-lab.html`. Firebase serves the extensionless URL. Test a practice prediction, reload, record a final verdict, export and undo. The JavaScript module uses no third-party dependencies.
