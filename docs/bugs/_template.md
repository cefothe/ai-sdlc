---
status: draft            # draft | confirmed — a human confirms the triage (DoR gate 10 blocks draft)
bugId: ''                # kebab slug; the task's specRef.featureId
severity: ''             # critical | major | minor | trivial
source: ''               # where it was reported: issue URL, incident id, support ticket, test run
relatedPrd: ''           # docs/prd/<slug>.md of the feature this regresses, if any
relatedAdrs: []          # DEC-NNNN the fix must honor, if any
bugStyle: v2             # v2 = a Process miss section whose Lesson feeds the lessons ledger (enforced); omit for legacy reports
---

# Bug: <one-line symptom>

> Canonical structure — every `##` section is REQUIRED and enforced by
> `bug-gate.js`. This report is handed verbatim to the planner, the test author,
> the implementer and the reviewers. The Reproduction section is the RED oracle:
> the test author turns it into a failing test before any fix is written.

## Summary
<What is broken, for whom, and since when. One or two sentences.>

## Environment
<Version / commit, environment (prod/staging/local), platform, configuration, data conditions.>

## Steps to reproduce
1. <first step>
2. <second step>

## Expected behavior
<What should happen — cite the PRD acceptance criterion or contract it violates, if one exists.>

## Actual behavior
<What happens instead: error text, wrong value, log excerpt, screenshot reference.>

## Impact
<Who/how many are affected, data or money at risk, workaround available or not. Justifies the severity.>

## Reproduction
<The failing test that proves the bug: test file path, the assertion, and the exact command that runs it, e.g. `npx jest tests/unit/orders/cancel.test.js -t "rejects double cancel"`. RED before the fix, GREEN after.>

## Suspected cause
<Where the defect likely lives (files/functions) and why — or "Unknown" with what was ruled out. The implementer fixes the root cause, not the symptom.>

## Process miss
<REQUIRED (bugStyle v2). Which part of the process let this through, and the one rule that would have stopped it. Enforced by bug-gate; confirmed reports feed the lessons ledger, which is shown to the next design, plan and implementer working on something similar.>
- Class: <assumption-unverified | precedent-ignored | requirement-gap | test-gap | environment | regression | other>
- Why the process missed it: <the stage (research, design, plan, test, review) and what it did not check — e.g. "the design assumed a candle request costs 10 tokens and no probe read the cost header">
- Lesson: <one rule a future design can apply — e.g. "Weigh the limiter by the venue's per-endpoint cost header, never one token per request">
- Applies to: <venues, components, topics this lesson is for, comma-separated — e.g. kalshi, rate limit, candles>
