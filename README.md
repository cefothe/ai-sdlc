# ai-sdlc

**A Decision Engine for AI software delivery, built on Claude Code.**

`ai-sdlc` turns software delivery into a series of *well-framed decisions the
framework executes deterministically*. Operators front-load the load-bearing
decisions through a Definition-of-Ready gate; an isolated-worktree pipeline
dispatches specialized agents through design → plan → implement → cross-harness
review; every change is sealed with a signed attestation; the pull request opens
itself. The operator's job is **decision steward**, not typist.

It keeps the proven strengths of the earlier promise-theory framework —
token-budgeted **cxpak** context (the measured d=1.82 quality lever), **promise
verification** as an advisory signal, deterministic **hooks**, and a
**measurement** harness — and adds the Decision-Engine control plane on top.

> **Why a Decision Engine?** The framework's own experiments showed that
> injecting feedback into an agent *after* it acts degrades quality (R5 d=−0.64;
> R15 d=−1.37), while structured context *before* it acts is the real win
> (d=1.82). So this framework decides **before** dispatch and never runs a
> feedback-retry loop on the author. See [Research provenance](#research-provenance).

### 📚 Documentation

- **[Getting started](docs/getting-started.md)** — runnable walkthrough (`npm run demo`, adopt a repo, write a task, dispatch it).
- **[Architecture](docs/architecture.md)** — module map, the seam pattern, extension points, design rationale.
- **[Native Teams runbook](docs/operations/native-teams-review.md)** — how the review team maps to Claude Code Native Teams.
- **[PRD guide](docs/prd/README.md)** — feature docs as enforced references.

New here? Run `npm install && npm run demo` to watch one task go through the
whole pipeline in a few seconds.

---

## Table of contents

- [The big picture](#the-big-picture)
- [Install in your Claude Code](#install-in-your-claude-code)
- [End-to-end lifecycle](#end-to-end-lifecycle)
- [Governed context: product, architecture, spec](#governed-context-product-architecture-spec)
- [Evidence before design](#evidence-before-design)
- [Documentation search](#documentation-search)
- [cxpak in the pipeline](#cxpak-in-the-pipeline)
- [Speed contract](#speed-contract)
- [Harness components and the HITL gate](#harness-components-and-the-hitl-gate)
- [Bugs and migration](#bugs-and-migration)
- [Evidence, measurement and the maintain loop](#evidence-measurement-and-the-maintain-loop)
- [The Step 0–13 pipeline](#the-step-013-pipeline)
- [Capability map: skills, agents & teams as stages](#capability-map-skills-agents--teams-as-stages)
- [Cross-harness review & attestation](#cross-harness-review--attestation)
- [Decisions (ADRs) & PRDs as enforced references](#decisions-adrs--prds-as-enforced-references)
- [Onboarding an existing project (brownfield)](#onboarding-an-existing-project-brownfield)
- [Multi-repo workspaces (one folder, many repos)](#multi-repo-workspaces-one-folder-many-repos)
- [Using it with Claude Code](#using-it-with-claude-code)
- [Commands & scripts](#commands--scripts)
- [Repository layout](#repository-layout)
- [Testing & gates](#testing--gates)
- [Research provenance](#research-provenance)

---

## The big picture

The framework splits into a **control plane** (plain, fully-tested Node — the
gates, pipeline, resolvers, attestation) and an **execution plane** (Claude Code
— agents, skills, Native Teams, tools). `.ai-sdlc/*.yaml` is the wiring between
them: change *who does what* without touching code.

```mermaid
flowchart LR
    subgraph CP["Control plane (Node, tested)"]
      DoR["DoR gate<br/>decision-engine/"]
      PIPE["Step 0–13 pipeline<br/>pipeline/"]
      CAP["Capability resolver<br/>pipeline/capabilities"]
      ATT["Attestation<br/>attestation/"]
      GATE["Convergence gate<br/>measurement/"]
    end
    subgraph EP["Execution plane (Claude Code)"]
      AG["Specialized agents"]
      SK["Skills (/code-plan …)"]
      TEAM["Native Teams"]
    end
    CFG[".ai-sdlc/*.yaml<br/>(the wiring)"]
    CFG --> CAP
    CAP --> AG & SK & TEAM
    PIPE --> CAP
    DoR --> PIPE --> ATT
    GATE -. verifies invariants .-> CP
```

Operator entry points, all sharing the same tested core:

| Command | What it does |
|---|---|
| `/ai-sdlc:init [dir] [--workspace]` | Scaffold `.ai-sdlc/` + backlog + product context, architecture, flow/pace/checkpoint config (brownfield-safe) |
| `/ai-sdlc:architecture [refresh]` | Build the architecture from the code: overview + one doc per component, with diagrams |
| `/ai-sdlc:new "<title>"` | Product panel (PM/PO, +CMO/CPO if strategic) shapes a **product-only** PRD against the product context |
| `/ai-sdlc:design <slug>` | Architect panel → design doc (diagrams, schema, interfaces, AC test map) + load-bearing ADRs + dependency-ordered tasks |
| `/ai-sdlc:bug "<title>"` | Triage a bug into a confirmed report with a runnable reproduction, then a fix task |
| `/ai-sdlc:execute <task-id>` | Full lifecycle for one backlog task, within the speed contract |
| `/ai-sdlc:validate [task-id]` | Definition-of-Done gate — every configured check must pass (hard-enforced) |
| `/ai-sdlc:review [base]` | Just the cross-harness review team on a branch |
| `/ai-sdlc:migrate [--apply]` | Re-check every PRD, design, ADR, the context docs and open tasks against the current gates |
| `/ai-sdlc:metrics` · `/ai-sdlc:evals` | Delivery metrics vs baseline · agent-config evals from past runs |
| `/ai-sdlc:maintain` · `/ai-sdlc:lessons` | Control bands → diagnosis → bounded jobs · recurring review findings → CLAUDE.md proposals |
| `npm run …` | `init`, `validate-schemas`, `convergence-gate`, `decisions`, `dod`, `task` |

## Install in your Claude Code

`ai-sdlc` installs as a Claude Code plugin from its own single-plugin marketplace
(`.claude-plugin/marketplace.json` + `.claude-plugin/plugin.json`). Installing
registers the `/ai-sdlc:*` commands, the specialized agents and skills, and all
four hooks (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`).

### Prerequisites

- **Claude Code** — CLI, desktop app, or an IDE extension.
- **Access to the repo.** `cefothe/ai-sdlc` is **private**, so the machine you install
  from needs Git/GitHub read access to it. Simplest is the GitHub CLI signed in as an
  account with access: run `gh auth login`, then `gh auth status` should list that
  account. (Public marketplaces don't need this; a private one does.)
- **Node.js ≥ 22** — runs the decision-engine gates and the one runtime dependency.
- **cxpak (recommended)** — the token-budgeted context engine and the measured **d=1.82**
  quality lever. The plugin ships a `.mcp.json` that registers the cxpak MCP server
  (`cxpak serve --mcp .`), so it activates automatically **once `cxpak` is on your PATH**
  (`cargo install cxpak`, or your platform's package). Without it the pipeline still runs,
  but implementers work without pre-action structural context. cxpak **3.x** is expected
  (op-based intent-tools: `cxpak_context`, `cxpak_graph`, `cxpak_review`, `cxpak_insight`).

### Install

In any Claude Code session:

```
/plugin marketplace add cefothe/ai-sdlc
/plugin install ai-sdlc
/reload-plugins
```

1. **`marketplace add`** clones the plugin's marketplace (private repo → uses your Git/`gh` auth).
2. **`install`** installs the plugin at the marketplace's current commit.
3. **`reload-plugins`** activates it in the running session — no restart needed (or just restart Claude Code).

After the reload you should see the commands (`/ai-sdlc:init`, `:new`, `:design`,
`:execute`, `:review`, `:validate`) and the agents/skills listed.

> **On a machine without `gh`/that shorthand fails**, add via the explicit Git URL instead:
> `/plugin marketplace add https://github.com/cefothe/ai-sdlc.git`

### Activate promise verification (one-time)

The `Stop` hook loads the promise registry via `js-yaml` — the **only** runtime
dependency. Plugin installs don't run `npm install`, so run it once in the
installed plugin directory:

```bash
cd ~/.claude/plugins/cache/ai-sdlc/ai-sdlc/<version> && npm install --omit=dev
```

(`<version>` is the installed manifest version, e.g. `2.3.0`.) Until then the hook
degrades gracefully — it logs an actionable notice to `promise/logs/hook-errors.jsonl`
and never blocks the session.

### Updating to a newer version

When changes land on the repo's default branch:

```
/plugin marketplace update ai-sdlc
/plugin install ai-sdlc          # re-installs at the new commit
/reload-plugins
```

If `install` reports *"already installed"* and skips (the manifest version is
unchanged), force a clean pull:

```
/plugin uninstall ai-sdlc
/plugin install ai-sdlc
/reload-plugins
```

### Verify / troubleshooting

| Symptom | Fix |
|---|---|
| Commands don't appear after install/update | Run `/reload-plugins` (or restart). A fresh install/update only takes effect after a reload. |
| `marketplace add` "succeeded" but nothing installs | The private-repo clone needs auth — confirm `gh auth status` lists an account with read access, or use the explicit `https://…/cefothe/ai-sdlc.git` URL. |
| `Duplicate hooks file detected` on load | You're on an old build — update to the latest commit (the manifest no longer declares `hooks`, which the standard `hooks/hooks.json` auto-loads). |
| Promise verification inactive | Run the one-time `npm install --omit=dev` in the installed plugin dir (above). |

### First use in a project

Point Claude Code at your repository, scaffold the framework, then run a task:

```
/ai-sdlc:init            # scaffold .ai-sdlc/ + backlog (brownfield-safe, non-destructive)
/ai-sdlc:new "<title>"   # shape a feature → PRD → DoR-ready task
/ai-sdlc:execute <id>    # run one backlog task through the pipeline
```

---

## End-to-end lifecycle

```mermaid
flowchart TD
    CTX["Product context + architecture<br/>docs/product · docs/architecture (+ components/)"] -.-> NEW
    IDEA[Idea / feature] --> NEW["/ai-sdlc:new → PRD<br/>(PRD gate, human approves)"]
    BUG[Bug] --> BR["/ai-sdlc:bug → confirmed report<br/>(bug gate, runnable repro)"]
    NEW --> DES["/ai-sdlc:design → design doc + ADRs<br/>(design gate: diagrams, schema, AC map)"]
    DES --> TASKS["Dependency-ordered tasks<br/>backlog/tasks/&lt;ID&gt;.md"]
    BR --> TASKS
    TASKS --> DOR{"Definition-of-Ready<br/>gates 1–11 (PRD / design / bug,<br/>time-boxed ACs)"}
    DOR -- "not ready" --> FIX["Refuse + reasons"] --> TASKS
    DOR -- "admitted" --> PLAN["Plan + execution manifest<br/>(spec, ADRs, architecture slice injected)"]
    PLAN --> IMPL["RED tests → node implementers<br/>(worktree, sandboxed accepts)"]
    IMPL --> CONF["Conformance vs architecture"]
    CONF --> REVIEW["Cross-harness review team<br/>(Codex, full findings)"]
    REVIEW -- "changes requested" --> IMPL2["Fix + re-review"] --> REVIEW
    REVIEW -- "approved" --> DOD["DoD gate (build, tests,<br/>integration, architecture docs)"]
    DOD --> HITL{"HITL checkpoints<br/>(always a human)"}
    HITL --> PR["PR with validation report<br/>+ run record"]
    PR --> MERGE["Human merges"]
```

Every ticket runs under the [speed contract](#speed-contract): a wall-clock budget
(60 min by default), stage timings in the run record and the PR, and no waiting on
long observations inside a ticket.

The aspirational target (inherited from the reference architecture): a
well-front-loaded task passes this pipeline **unattended ~95% of the time**; the
other 5% surface as decisions the operator missed and feed back into the gate.

---

## Governed context: product, architecture, spec

Agents never guess what the product is or how the system fits together; that knowledge
lives once per repo, is **gated** (it must be complete to be used) and is **injected** into
the stages that need it.

| Document | Gate | Who gets it |
|---|---|---|
| `docs/product/context.md` — vision, personas, capabilities, glossary, metric baselines, regulatory constraints | `product-context.js` | discovery panel, clarify; PRDs must name a persona and cite a baseline |
| `docs/architecture/overview.md` — components + code paths, contracts (`A → B`), data ownership, deployment, invariants; component diagram + sequence diagrams | `architecture-context.js` | architects (in full); every task gets the slice it reaches |
| `docs/architecture/components/<slug>.md` — one per component: responsibility, code, interfaces, dependencies, data, internal structure + diagram, key flows + sequence diagram, failure modes, decisions, testing | `component-docs.js` | the task's touched components (≤3, budgeted); `architecture_lookup` |
| `docs/architecture/features/<feature>.md` — one per PRD, high-level: the feature / user journey across every component it touches (`components:`), component diagram + end-to-end sequence with failure path, contracts (each declared in the overview), data ownership, quality attributes | `feature-architecture.js` (architecture root + design gate) | plan, implementer, reviewers (between PRD and design); its components select the component docs; `architecture_lookup` with `feature`; conformance flags a change outside its components |
| `docs/prd/<feature>.md` — 10 sections, measurable metrics, ACs, no open questions | `prd-gate.js` (DoR gate 8) | plan, implementer, reviewers |
| `docs/design/<feature>.md` — the detail under the feature architecture: component diagram, sequence with failure path, ER diagram, concrete schema + interfaces, every PRD AC mapped to a test | `design-gate.js` (DoR gate 9) | plan, implementer, reviewers; replaces the ad-hoc design panel |
| `.ai-sdlc/_decisions/DEC-*.yaml` — ADRs | `decisions.js` quality check | injected as constraints ("cite the DEC id, stop if one blocks") |

- **Diagrams are enforced**, drawn by each doc's author with the `mermaid-diagrams` skill
  (`node decision-engine/mermaid.js <doc> --require component,sequence,er` checks one doc).
- **Pull, not only push:** the `ai-sdlc-context` MCP server (`mcp/context-server.js`) serves
  `architecture_lookup`, `architecture_contracts`, `product_lookup`, `spec_lookup`,
  `decision_lookup`, `reference_lookup` (recorded spikes, probes and guides), `lessons_lookup`
  (rules past bugs taught) and `docs_search` / `docs_read` (search every section of the repo's
  docs, see [Documentation search](#documentation-search)) to every agent mid-task; cxpak gives
  token-budgeted code context.
- **Kept current:** a PRD adds new personas/terms/baselines to the product context; a design
  that adds a component (`New component: <name>`) must list it in the overview with its own
  component doc; a design needs its feature architecture and may change only the components it
  lists; the DoD gate re-validates `docs/architecture/` whenever a change touches it;
  `architecture-conformance.js` checks the real diff against the declared components and contracts.
- **Monorepo:** each subproject may carry its own overview; cxpak and the slices are scoped
  per touched subproject.

## Evidence before design

Why this exists: an audit of a real project (premia_v3, 129 tasks in 73 days) found about
15 of 40 confirmed bugs were *assumptions about outside systems nobody probed* (a candle call
that costs 50 tokens, not 10; a close-time field read from the wrong key; a vendor column that
turned null), research on how similar problems are solved ran 15 days **after** the build, and
spikes, guides and bug lessons never reached the agents. Version 2.9.0 turns those into gates.
Every check below applies to documents that opt in with `designStyle` / `interviewStyle` /
`bugStyle: v2` (the templates scaffold it); older documents get an advisory, nothing breaks.

| Gate | What it requires | Where |
|---|---|---|
| **External contracts** (design) | One table row per call to a system you do not own: auth, rate limit **and cost**, pagination, nullable/optional fields, errors, and a `Verified` cell with a date and evidence (probe, sample, fixture). A spike-only row is advisory ("provisional"); `assumed` / `TBD` blocks. Required when frontmatter says `externalContracts: required`, a label is integration/api/external/webhook, or the text names a third-party / venue API / webhook; `externalContracts: none` opts out | `decision-engine/external-contracts.js` |
| **Discovery interview** (PRD) | The operator's recorded answers (Question / Answer / Answered by / Date): who is hurt today and what it costs, what success is worth, why now, what else could solve it, and for integrations the outside systems depended on. Answers >= 20 chars and attributed to a person, never an agent | `prd-interview.js`, `prd-gate.js` |
| **Design interview** (design) | Why this is built, alternatives and why they lost, what a failure costs, what we or others already built (precedent), and for integrations the assumed outside behaviour | `design-interview.js`, `interview-gate.js` |
| **Prior art** (design) | Researched *before* the way is chosen: >= 2 external precedents (URL or recorded doc) and >= 1 internal sibling implementation (a repo path that must exist), each with **what we take and what we reject and why**; or a `No … precedent: searched …` line. `priorArt: none` opts out | `prior-art.js` |
| **Plan HOW checks** (analyze gate) | The plan names every AC (`AC1..ACn`), every external call from the External contracts table and every internal precedent, and carries an `## Operator confirmations` row (by a person) for each call that is unverified or spike-only | `analyze-gate.js` (`planHowChecks`) |
| **Stop on a contradicted assumption** (implementer) | The prompt says: code to the External contracts row; when the real endpoint disagrees, do not code around it. The implementer returns `contradictions[] = {call, expected, observed, evidence}`; the run halts (`abortedAt: implement`) for a human | `pipeline/steps.js`, `pipeline/execute.js` |
| **Reference docs** | `docs/spikes`, `docs/guides`, `docs/validation` reach the spec block when the task cites a doc by path or the doc declares matching `topics:` frontmatter; name-only matches are one "possibly related" line (measured about half right, so not pushed in full) | `reference-docs.js` |
| **Lessons ledger** (bug) | A `bugStyle: v2` report has a **Process miss**: class (assumption-unverified, precedent-ignored, requirement-gap, test-gap, environment, regression, other), why the process missed it, one lesson, what it applies to. Confirmed lessons are appended to the spec of matching tasks as `LESSONS FROM PAST BUGS` and served by `lessons_lookup`; `node decision-engine/lessons-ledger.js --summary` counts them per class | `lessons-ledger.js`, `bug-gate.js` |

The flow steps that ask the operator (always via `AskUserQuestion`, never answered by an agent):
`new.md` 4a-bis (discovery interview), `design.md` 1a (prior art), 1b (external contracts) and 3d
(design interview), `execute.md` 4b-bis (operator confirmations), `bug.md` 4a (process miss).

**Limits, stated plainly.** The gates check that evidence is present and shaped right, not that
the research was good: a date and the word "probe" pass without a probe having run, and a name in
"Answered by" proves nothing about who answered. They help the venue-assumption bugs, not
internal-logic, performance or flaky-test bugs.

---

## Documentation search

One section-level index of the repo's own docs (PRDs, designs, ADRs, bug reports, spikes,
guides, plans, architecture) replaces per-module matchers.

| Piece | What it is |
|---|---|
| Index (`decision-engine/doc-index.js`) | Markdown and ADR yaml chunked by heading into SQLite FTS5 (`node:sqlite`). BM25 over title / heading / body / **identifiers** (`closed_time`, `x-ratelimit-cost`, `/candlesticks`, DEC ids, weighted highest). Superseded docs are demoted and flagged. A local cache at `.ai-sdlc/index/docs.sqlite` that ignores itself in git |
| Always fresh | Before every search the index checks each file's size and mtime (a stat pass, ~20 ms at 1,100 docs) and re-chunks only what changed by content hash. **No reindex step belongs in any ticket or design flow** |
| MCP tools (`mcp/context-server.js`) | `docs_search {query, kinds?, limit?}` returns ranked sections (path, heading, status, snippet; `SUPERSEDED` marked); `docs_read {path, heading?}` reads one doc or one section. Async tools answer with a promise |
| Pushed into the spec | `makeSpecFetcher` appends a `RELATED KNOWLEDGE` block: top matching sections the spec does not already carry (`flow.yaml` `search.push`, `pushItems`, `pushChars`) |
| Flow steps | `new.md` 1a, `design.md` 1a-0, `execute.md` 4-pre, `bug.md` 2b; `/ai-sdlc:index` for maintenance |
| Optional vectors | Pinned local model (bge-small-en-v1.5, int8) via transformers.js, installed on demand outside the package dependencies (`node decision-engine/doc-embed.js install`, ~0.5 GB, nothing leaves the machine). One JSONL line per section keyed by content hash under `.ai-sdlc/index/vectors/` (committed, sorted, merge-friendly); hybrid ranking fuses keyword and vector by reciprocal rank. `doc-index.js embed [--gc]` and `check` (CI) maintain it |

**Measured on premia_v3** (1,103 docs, 13,452 sections, 338 cases harvested from what tasks,
bugs and designs cite, with the citations removed from the query; `node measurement/retrieval-eval.js <repo> [--embeddings]`):

| Case (markdown only) | n | 2.9.0 matching, top-5 hit | Keyword search, top-5 hit | Keyword + vectors, top-5 hit |
|---|---|---|---|---|
| All | 320 | 40% | **82%** | 82% |
| Tasks | 257 | 46% | 94% | 95% |
| Bugs | 36 | 22% | 39% | 39% |
| Designs | 27 | 7% | 30% | 15% |

Keyword search roughly doubles accuracy (MRR 0.27 -> 0.59; build 1.5-2.2 s, query ~50 ms).
**Vectors did not earn their place there**: 0-3 points better on tasks, worse on markdown-only
design queries, re-weighting the fusion did not help, embedding 13k sections took 7 minutes and
queries cost ~170 ms. So `search.mode` defaults to `keyword`; `hybrid` / `auto` is opt-in. The
ground truth is citations, which favour matching words, so paraphrase gains are unmeasured.
Bug and design queries stay weak either way: retrieval is not what limits them.

---

## cxpak in the pipeline

cxpak is the local Homebrew binary (`cxpak serve --mcp .` from the plugin's `.mcp.json`, one
process per Claude session), **not** a docker image: only commitward and slicr run as docker
components. What was measured on premia_v3 (25M tokens, 5,862 files) and what changed:

| Finding | Change |
|---|---|
| `cxpak overview --tokens 6k` was identical for every task: 13 files, 12 in `matcher/`, `scripts/`, `docs/`, none under `internal/trading`; `--focus` changed nothing; `--workspace <dir>` listed only that directory (13 s vs 37 s cold) | `makeCxpakFetcher` derives `--workspace` scopes from the task's code references snapped to the architecture overview's component directories (`decision-engine/cxpak-scope.js`: max 3, budget split, whole-repo fallback; declared monorepo projects still win). 99 of premia's 101 open tasks get a scope |
| cxpak 3.1.3's dependency graph held 377 nodes (256 SQL, 103 Python, 10 Rust, 5 Go tests) and no Go source file; a minimal two-package Go module also gave none (3.8.1 is the latest stable, not yet tested) | trace / blast radius cannot be relied on for Go on 3.1.3; scoping uses the architecture overview, not the graph |
| 9 of 814 sessions called cxpak MCP tools (26 calls, 3 failed on missing required arguments) | the implementer prompt names the tools with their required arguments (`cxpak_graph` `trace` needs `target`, `cxpak_context` `search` needs `pattern`) and warns off `cxpak_context` op `context` |

Open: cold CLI calls still take 13-37 s (caching by commit is not built); file order inside a scope looks alphabetical, probably because the Go graph is empty.

---

## Speed contract

A ticket should finish fast with enough confidence, not wait for hours.

- `flow.budget.maxMinutes` (default 60) and `maxCalls` are enforced on every dispatch
  (abort `budget`); per-stage seconds land in `result.steps.timings`, the run record and
  the PR's Time row.
- **DoR gate 11** rejects acceptance criteria that demand long wall-clock observation
  ("over 24 h", "for a venue-day") — those become maintain jobs, not ticket work.
- `kind: spike` tasks skip the design panel and the RED-oracle machinery.
- Design sizes its panel to the risk, records only load-bearing ADRs in one batch, and
  splits work into tasks with real dependencies only; `task-order.js --waves` lists the
  tasks that can run in parallel.
- Secondary reviewers run at medium reasoning effort; the primary code and security
  reviewers at high.

On the pm-data-bench benchmark this took a spike ticket from ~9 h to 14 min, and a full
implementation ticket to 38 min plus a 15 min fix round.

## Harness components and the HITL gate

`/ai-sdlc:execute` plugs in published components behind their contracts, configured by
`.ai-sdlc/flow.yaml` (defaults apply without it; each runs as a pinned image with an
in-process fallback recorded as degraded):

| Piece | Behaviour |
|---|---|
| Pace layers (`pace.js`) | fast / normal / slow by path, raised by HITL claims and low trust, never lowered; slow opens draft PRs with the full review team |
| Execution manifest (slicr contract) | the plan emits file-scoped nodes; validated before any code is written |
| RED-oracle executor | tests are written and committed RED first; each node's implementer edits only its files and must turn its accept GREEN |
| Sandbox (cordon) | accept commands run sandboxed when configured |
| HITL gate (commitward contract) | before push, checkpoints (gate self-modification, DB migrations, CI, secrets, destructive ops, …) **always stop for a human**; an ack is recorded only in the human's words; an unevaluable registry blocks |

## Bugs and migration

- **Bugs** enter through `/ai-sdlc:bug`: a triaged report at `docs/bugs/<id>.md` with
  numbered repro steps, severity and a runnable Reproduction, confirmed by a human
  (DoR gate 10). At execute, the fix node accepts on the reproduction test (RED → GREEN).
- **Migration** (`/ai-sdlc:migrate`) scans every PRD, design doc, ADR, the context docs,
  component docs and open tasks against the current gates; `--apply` adds structure only
  (skeletons, links, placeholders that still count as empty), so nothing passes by
  migration alone. For an existing project it also gives every feature (approved PRD or
  design) a feature architecture: the scan lists the components each feature touches with
  their evidence (named by its design/PRD, owners of its tasks' code paths) and the overview
  contracts between them, `--apply` scaffolds the doc from that, and architects write the
  journey from the code.

## Evidence, measurement and the maintain loop

- Each run commits its plan (`docs/plans/<task>.md`), records plan drift for reviewers,
  and writes the PR body as a validation report (gates, ACs + evidence, review,
  conformance, pace, time, degraded seams).
- Every run appends a record to `.ai-sdlc/runs.jsonl`; `/ai-sdlc:metrics` reports agent
  success rate, cost per success, rework, lead time and change-failure rate against a
  baseline, each with an owner.
- `/ai-sdlc:evals` re-runs harvested tasks headless to gate agent-config changes.
- `/ai-sdlc:maintain` watches control bands (Western Electric rules) and turns signals
  into a read-only diagnosis, a draft bug report, or a capped maintenance job.
- `REVIEW.md` sets the review contract (skip paths, nit cap); `/ai-sdlc:lessons` turns
  findings that recur across runs into proposed CLAUDE.md lines.
- `scripts/lint-agents-skills.js` and the usage-telemetry hook keep the agent and skill
  library healthy.

---

## The Step 0–13 pipeline

`pipeline/execute.js` runs one admitted task. Deterministic steps are plain Node;
the agent steps go through an injected `spawn` seam (Task tool interactively,
`claude -p` unattended). **Pattern C** is enforced: the parent tree stays
read-only on its base branch; all code work happens in `.worktrees/<task-id>/`.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant G as Git (worktree)
    participant A as Agents
    O->>O: 0 sweep · 1 validate(DoR) · 2 branch
    O->>G: 3 setup worktree (Pattern C guard)
    O->>O: 4 begin (flip status, .active-task)
    O->>A: 5 design panel → plan → implement
    A-->>O: 6 dev return { commitSha, verifications }
    O->>A: 7 review prompts (+ promise context)
    A-->>O: reviewer verdicts (Native Team)
    O->>O: 8 aggregate · 9 iterate (informed retry)
    O->>G: 10 finalize (ACs, → completed/) · sign attestation
    O->>G: 11 push · open PR · 12 sibling PRs
    O->>G: 13 cleanup (always, finally)
```

| Step | Name | Note |
|---|---|---|
| 0 | sweep | remove merged worktrees |
| 1 | validate | DoR gate — abort if not admitted |
| 2 | compute-branch | `ai-sdlc/<id>-<slug>` |
| 3 | setup-worktree | Pattern C: refuses off-branch/dirty parent |
| 4 | begin-task | flip status → In Progress, write `.active-task` |
| 5 | build-dev-prompt | cxpak + design + plan context |
| 6 | parse-dev-return | requires real `commitSha` + `verifications` |
| 7 | build-review-prompts | resolved reviewer team + promise context |
| 8 | aggregate-verdicts | APPROVED iff all approve, no critical/major |
| 9 | iterate | fresh dev **with** reviewer feedback (R16 informed retry) |
| 10 | finalize | verify ACs → Done → `backlog/completed/` |
| 11 | push-and-pr | opens the PR |
| 12 | sibling-prs | one PR per cross-repo change |
| 13 | cleanup | always runs (finally) |

---

## Capability map: skills, agents & teams as stages

`.ai-sdlc/capabilities.yaml` binds each pipeline stage to a **provider** — an
existing **skill** (`code-plan`, `code-review-pr`) or a specialized **agent**
(`java-pro`, `qa-code-reviewer`, `architect-review`). Routing picks the right
provider per task; `pipeline/capabilities.js` resolves it. **This file is the
org chart** — add an agent to a stage by editing YAML, no code change.

```yaml
spec:
  stages:
    design:                        # architects shape the approach FIRST → ADR
      panel: true
      providers:
        - { role: solution-architect, type: agent, name: architect-review }
        - { role: backend-architect,  type: agent, name: backend-architect }
      routing:
        - when: { labels: [auth, payment, pii] }   # security front-loaded
          addProvider: { role: security-architect, type: agent, name: security-auditor }
    plan:
      provider: { type: skill, name: code-plan }
    implement:
      provider: { type: agent, name: claude, harness: claude }
      routing:
        - when: { languages: [java] }
          provider: { type: agent, name: java-pro, harness: claude }
    review:
      team: true                   # 3+ → Native Team
      providers:
        - { role: code-reviewer,     type: agent, name: code-reviewer,     harness: codex }
        - { role: test-reviewer,     type: agent, name: test-automator,    harness: codex }
        - { role: security-reviewer, type: agent, name: security-auditor,  harness: codex }
      routing:
        - when: { javaTestFiles: true }            # route Java tests to qa-code-reviewer
          replaceRole: test-reviewer
          addProvider: { role: test-reviewer, type: agent, name: qa-code-reviewer, harness: codex }
        - when: { labels: [architecture, refactor] }
          addProvider: { role: architect-reviewer, type: agent, name: code-review-architect, harness: codex }
    test:
      provider: { type: agent, name: test-runner }
```

**Native Teams** (`pipeline/team-plan.js`): when a stage resolves 3+ providers
(the normal review team, a large design panel), `buildTeamPlan` marks it a
`native-team` — the orchestrator runs `TeamCreate → Task each teammate → collect
JSONL verdicts → TeamDelete`. Fewer than 3 → parallel `Task` calls. Unattended
mode uses parallel `claude -p` (independent reviewers need no shared inbox). See
[`docs/operations/native-teams-review.md`](docs/operations/native-teams-review.md).

---

## Cross-harness review & attestation

Reviewer independence is **mechanical**, not promised. `attestation/attestation.js`
produces an ed25519-signed v6 Merkle envelope over the reviewer transcripts, and
`verifyEnvelope` **rejects any envelope where a reviewer ran on the implementer's
harness**. If Claude implemented, only Codex-harness reviewers can attest.

```mermaid
flowchart LR
    IMPL["Implementer<br/>harness: claude"] --> DIFF[diff]
    DIFF --> R1["code-reviewer<br/>codex"]
    DIFF --> R2["test-reviewer<br/>codex"]
    DIFF --> R3["security-reviewer<br/>codex"]
    R1 & R2 & R3 --> MERK["Merkle root of transcripts"]
    MERK --> SIG["ed25519 sign → v6 envelope<br/>.ai-sdlc/attestations/"]
    SIG --> VER{"verifyEnvelope"}
    VER -- "reviewer harness == implementer?" --> REJECT["REJECT (collusion)"]
    VER -- "all reviewers ≠ implementer + sig valid" --> OK["seal → merge allowed"]
```

Cross-harness safety is checked twice: at **resolve time**
(`resolveReviewTeam` throws) and at **verify time** (the signed envelope). The
convergence gate asserts both in CI.

---

## Decisions (ADRs) & PRDs as enforced references

**ADRs** are first-class `Decision` records in `.ai-sdlc/_decisions/DEC-NNNN.yaml`
(`decision-engine/decisions.js`), with a lifecycle `proposed → open → answered`.

```bash
npm run decisions -- new --summary "Use ed25519 for attestation" \
  --options ed25519:chosen,rsa:rejected
npm run decisions -- list
# DEC-0001  [answered]  Sign attestation envelopes with ed25519 rather than RSA
```

**PRDs** live in `docs/prd/<feature>.md`. A task links to both:

```yaml
references:
  - docs/prd/auth-revamp.md          # PRD (feature description)
  - .ai-sdlc/_decisions/DEC-0007.yaml # ADR
specRef: { source: adopter-rfc, featureId: auth-revamp, artifactPath: docs/prd/auth-revamp.md }
```

**What makes them load-bearing:** DoR gate 3 resolves every `references[]` entry
**and** `specRef.artifactPath`. A task pointing at a PRD/ADR that doesn't exist
is **refused admission** — links can't rot silently.

**Definition of Done is hard-enforced.** A task has a DoR gate at *entry*; it also
has a **DoD gate at exit** (`dod-gate.js`, `.ai-sdlc/dod-config.yaml`) that runs the
project's **build + full test suite** and a marker scan, and **blocks** finalize/PR
(step 6b of `/ai-sdlc:execute`) unless they pass. Unlike the advisory promise gate
(R5 bars feeding *subjective* assessment to the author), the DoD gate is *objective*
— build/tests pass or they don't — and blocks the *pipeline*, so it's enforced from
day one. No task is Done with a red build or failing tests. Run standalone with
`/ai-sdlc:validate` or `npm run dod`.

**The PRD is product-only.** `/ai-sdlc:new` and the product panel (PM/PO/CMO/CPO)
never ask technical questions — language, framework, database, hosting, and
build-vs-buy are **design-stage decisions**, not PRD content. The PRD gate flags a
`technical-leakage` advisory if a PRD names a stack/DB/infra. Those choices are made
by `/ai-sdlc:design`, which runs an architect panel with a standard prompt
(`commands/references/design-panel-prompt.md`) + an **ADR-coverage checklist**
(`commands/references/adr-coverage-checklist.md`) and `npm run adr-coverage`, so the
design phase reliably produces comprehensive ADRs — one per foundational area
(stack, datastore, build-vs-buy, resilience, scale, cost, security, observability,
API, read-path), each with Context/Options/Rationale/Consequences/Confidence.

**PRD → Design doc → ADRs → tickets.** The PRD is the *what/why*; a **design doc**
(`docs/design/<feature>.md`, validated by `design-gate.js`) is the detailed
technical *how* — full schema DDL, module boundaries, data flow — and it links
the **ADRs**, each an *atomic* decision recorded with its canonical
[Context / Decision-rationale / Consequences / Confidence](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html)
sections (`npm run decisions -- new --context … --rationale … --consequences …`).
Keeping decisions atomic in ADRs and the detail in the design doc stops a rich
schema from being compressed into a one-line ADR and lost.

**PRDs are governed, not just linked.** Every PRD follows one canonical structure
(`docs/prd/_template.md`) enforced by `prd-gate.js`, and carries `status: draft |
approved`. **DoR gate 8** refuses a task whose PRD is malformed (missing/empty
canonical sections, placeholder markers) or still `draft` — so a **human must
review and set `status: approved`** before any code is written or PR opened.
Structure + approval are enforced; PRD *quality* (measurable metrics, thin
sections) is scored **advisory**. Check anytime: `npm run validate-prd -- docs/prd/<slug>.md`.

**Designs are governed too.** The same way gate 8 makes the PRD load-bearing,
**DoR gate 9** makes the *design* load-bearing: a feature task cannot be admitted
for dispatch until `docs/design/<featureId>.md` exists, is structurally valid (all
canonical sections + at least one linked ADR via `design-gate.js`), and is
`status: approved`. This enforces the `new → design → execute` lifecycle — no task
reaches a worktree on an un-architected feature. Task scaffolding itself lives in
`/ai-sdlc:design` (seeded from the ADRs), not `/ai-sdlc:new`, so a task can never
predate its architecture. Teams that want completeness (not just presence) set
`spec.designGate.requireCoverage: true` to also fail gate 9 on any uncovered
foundational decision area (`adr-coverage.js`).

The downstream half — a human approving the PR itself — is enforced with branch
protection + `CODEOWNERS`; see [PR human-in-the-loop](docs/operations/pr-human-in-the-loop.md).

---

## Onboarding an existing project (brownfield)

`init/init.js` adopts an existing repo **non-destructively** — it never edits
your source.

```mermaid
flowchart TD
    START["npm run init"] --> DET{"existing code / .git?"}
    DET -- yes --> BF["brownfield"]
    DET -- no --> GF["greenfield"]
    BF --> SCAF["scaffold .ai-sdlc/ (only missing files)"]
    SCAF --> CX["cxpak index the code"]
    CX --> SEED["seed backlog from TODO/FIXME + gh issues<br/>(dispatchable:false → DoR triage)"]
    SEED --> ADR["ADR bootstrap"]
    ADR --> IMP["import existing ADRs → answered Decisions"]
    ADR --> REV["reverse-engineer from manifests → PROPOSED Decisions"]
    IMP & REV --> RPT["triage-report.json"]
```

ADR bootstrap (`decision-engine/adr-bootstrap.js`) does **both**:

- **Import** existing ADRs from `docs/adr`, `doc/adr`, `docs/decisions` (Nygard/
  MADR) → `Decision` records; status maps to lifecycle (Accepted → `answered`).
- **Reverse-engineer** the decisions no one wrote down, from `package.json`,
  `pom.xml`, `go.mod`, `Dockerfile`, `k8s/`, CI config → **`proposed`** Decisions
  with evidence. These are *proposed, not accepted* — the architect panel + the
  operator ratify them (the framework never fabricates an owned decision).

```
$ node decision-engine/decisions.js bootstrap
1 ADR(s) imported, 3 proposed from code (lifecycle: proposed — ratify via architect review).
$ node decision-engine/decisions.js list
DEC-0001  [answered]  Use Postgres
DEC-0002  [proposed]  Runtime: Node.js
DEC-0003  [proposed]  Web framework: express
DEC-0004  [proposed]  Datastore: PostgreSQL
```

---

## Multi-repo workspaces (one folder, many repos)

A "project" can be one parent folder containing N git repos, governed by a
**single shared `.ai-sdlc/` config and one backlog**. Declared in
`.ai-sdlc/workspace.yaml` (`workspace/loader.js`).

```
capitalinvest/                 ← workspace parent (config + backlog live here)
├── .ai-sdlc/
│   ├── workspace.yaml
│   ├── capabilities.yaml · dor-config.yaml · quality-gate.yaml …
│   └── _decisions/
├── backlog/tasks/
├── web/                       ← repo id: web   (worktrees under web/.worktrees)
└── api/                       ← repo id: api
```

```yaml
kind: Workspace
spec:
  configScope: shared
  backlogRoot: ./backlog
  repos:
    - { id: web, path: ./web, defaultBranch: main }
    - { id: api, path: ./api, defaultBranch: main }
  crossRepo: { depGraphSpanning: true }   # a web task may depend on an api task
```

Each task sets `targetRepo: web`; the orchestrator resolves it to that repo's
worktree root and builds a **dependency graph spanning repos** (cycle-detected).
Paths are validated to stay inside the parent (no traversal).

---

## Using it with Claude Code

**Interactive** — a human in a session:

```
/ai-sdlc:execute AISDLC-42
```

Claude becomes the orchestrator: runs the deterministic steps as Node CLI calls
and dispatches agents via the **Task tool** (and **Native Teams** for the
3-reviewer stage). It opens the PR; you merge.

**Unattended** — CI / cron / autonomous:

```js
const { executePipeline } = require('./pipeline/execute');
const { makeClaudeCodeSeams } = require('./adapters/claude-code-spawner');
const { loadCapabilityMap } = require('./pipeline/capabilities');
const { evaluateDor } = require('./decision-engine/dor-gate');
const { loadTaskFile } = require('./decision-engine/backlog-task');

await executePipeline({
  taskId: 'AISDLC-42',
  task: loadTaskFile('backlog/tasks/AISDLC-42 - feat.md'),
  taskFilePath: 'backlog/tasks/AISDLC-42 - feat.md',
  completedDir: 'backlog/completed',
  capabilityMap: loadCapabilityMap('.ai-sdlc/capabilities.yaml'),
  taskContext: { languages: ['java'], files: ['src/Main.java'], labels: ['payment'] },
  evaluateDor,
  ...makeClaudeCodeSeams({ model: 'sonnet' }),   // spawn→`claude -p`, runner→git, gh→gh, fetchCxpak→`cxpak overview`
});
```

`makeClaudeCodeSeams` also supplies a **`fetchCxpak`** seam: when you don't pass
`cxpakContext`, the pipeline calls it to pull token-budgeted structural context
(`cxpak overview`) into the implementer's prompt — the same d=1.82 pre-action
lever the interactive `/ai-sdlc:execute` fetches at step 4c. It requires `cxpak`
on PATH and degrades to null (never blocks) when absent. Pass your own
`cxpakContext` or `fetchCxpak` to override.

| Claude Code primitive | Role here |
|---|---|
| Slash command `/ai-sdlc:execute` | operator entry point |
| Task tool | dispatches implementer + reviewer agents (`spawn` seam) |
| Native Teams | the 3-reviewer stage (`team: true`) |
| Agents / Skills | providers bound to stages in `capabilities.yaml` |
| Hooks (`hooks/*.js`) | non-blocking lint/verify on edit/stop |
| `settings.json` | enables Teams |
| `.mcp.json` | registers the cxpak MCP server (`cxpak_context`/`graph`/`review`/`insight`) |

### Example backlog task

```markdown
---
id: AISDLC-42
title: 'feat: add idempotent payment capture'
status: To Do
dispatchable: true
targetRepo: api
labels: [payment]
references:
  - docs/prd/payments.md
specRef: { source: adopter-rfc, featureId: payments, artifactPath: docs/prd/payments.md }
---
## Description
<!-- SECTION:DESCRIPTION:BEGIN -->
Capture must be safe to retry; a duplicate capture returns the original result.
<!-- SECTION:DESCRIPTION:END -->
## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 POST /capture with the same idempotency key returns the same 200 body
- [ ] #2 A second capture does not double-charge
<!-- AC:END -->
```

---

## Commands & scripts

| Command | Purpose |
|---|---|
| `npm run init [-- --workspace]` | Adopt a repo (greenfield or brownfield) |
| `npm run task -- "<title>" --refs a,b,c --ac "..."` | Scaffold a new backlog task (feature) |
| `npm run validate-schemas` | Lint schemas + validate `.ai-sdlc/` instances |
| `npm run validate-prd -- docs/prd/<slug>.md` | Check a PRD's structure + approval (gate 8) |
| `npm run dod -- --base main` | Definition-of-Done gate: every configured check (concurrent, `paths:`-scoped, optional CI wait) + markers (hard-enforced) |
| `npm run validate-design -- docs/design/<slug>.md` | Design-doc gate: canonical sections present + links ≥1 ADR |
| `npm run clarify -- docs/prd/<slug>.md` | Ambiguity gate: block on unresolved open questions (pre-approval) |
| `npm run analyze -- backlog/tasks/<id>.md [plan]` | Consistency gate: PRD↔plan↔task linkage/coverage (pre-implement) |
| `npm run convergence-gate` | Assert the architecture invariants (CI) |
| `npm run outcomes -- <runs.jsonl>` | Level-1 scorecard: completion/regression/review-loops/blast-radius |
| `npm run decisions -- new\|list\|import\|detect\|bootstrap` | Manage ADRs (`--context/--rationale/--consequences/--confidence`) |
| `npm run adr-coverage -- <root>` | Report foundational decision areas with no ADR (advisory) |
| `node decision-engine/architecture-context.js --validate` | Architecture gate: overview + every component doc + every feature architecture |
| `node decision-engine/component-docs.js <doc>` | Gate one component doc |
| `node decision-engine/feature-architecture.js <doc> \| --matrix` | Gate one feature architecture / print the feature × component matrix |
| `node decision-engine/mermaid.js <doc> --require component,sequence,er` | List a doc's diagrams; fail if a required kind is missing |
| `node decision-engine/doc-index.js update\|embed [--gc]\|check\|search "<q>"` | Documentation index: refresh (automatic anyway), embed vectors, CI check, search |
| `node decision-engine/doc-embed.js install` | One-time local embedding runtime + model (optional, only for hybrid search) |
| `node measurement/retrieval-eval.js <repo> [--embeddings]` | Measure retrieval quality from a repo's own citations |
| `node decision-engine/lessons-ledger.js [--summary]` | List the lessons bug reports taught, or count them per class |
| `node decision-engine/task-order.js --waves` | Tasks that can run in parallel |
| `node decision-engine/migrate.js [--apply]` | Migration report / structural fixes |
| `/ai-sdlc:init [dir] [--workspace]` | Scaffold `.ai-sdlc/` + backlog (wraps `npm run init`) |
| `/ai-sdlc:architecture [refresh]` | Overview + component docs from the code |
| `/ai-sdlc:new "<title>"` | Discovery panel → PRD |
| `/ai-sdlc:design <slug>` | Feature architecture + design doc + ADRs + tasks |
| `/ai-sdlc:bug "<title>"` | Bug report → fix task |
| `/ai-sdlc:execute <task-id>` | Run a task through the full pipeline |
| `/ai-sdlc:review [base]` | Standalone cross-harness review team |
| `/ai-sdlc:index` | Build/refresh the documentation index and committed vectors |
| `/ai-sdlc:migrate`, `/ai-sdlc:metrics`, `/ai-sdlc:evals`, `/ai-sdlc:maintain`, `/ai-sdlc:lessons` | Migration, metrics, evals, maintain loop, lessons |

---

## Repository layout

```
spec/schemas/          # 13 JSON-Schema resources (Pipeline, DorConfig, QualityGate,
                       #   Workspace, CapabilityMap, Decision, attestation-envelope …)
spec/validate-schemas.js
decision-engine/       # gates (dor, prd, design, bug, dod, hitl, external-contracts, prior-art,
                       #   interviews), context (product, architecture, component-docs,
                       #   spec-context, context-lookup, reference-docs, lessons-ledger),
                       #   doc-index/doc-search/doc-vectors/doc-embed (documentation search),
                       #   cxpak-scope, decisions, pace, mermaid, migrate, task-order, control-bands
pipeline/              # steps, execute, capabilities, manifest, node-executor,
                       #   plan-artifact, validation-report, maintain, flow-config
mcp/                   # ai-sdlc-context MCP server (architecture/product/spec/decision/reference/
                       #   lessons lookups, docs_search, docs_read)
quality-gate/          # promise-gate (advisory promise signal)
attestation/           # ed25519 + Merkle v6 cross-harness attestation
workspace/             # multi-repo loader + cross-repo dep graph
init/                  # brownfield init + config stubs
adapters/              # claude-code-spawner (binds seams to claude/git/gh)
measurement/           # convergence-gate, the statistical A/B harness (mt-executor),
                       #   retrieval-eval (documentation search quality)
promise/ hooks/ contexts/   # kept strengths: promise verification, hooks, tech guides
commands/              # /ai-sdlc:init, architecture, new, design, bug, execute, review,
                       #   validate, migrate, metrics, evals, maintain, lessons, index (+ qa/)
agents/ skills/        # specialized agents; skills (code-*, qa-*, mermaid-diagrams, …)
rules/                 # context-protocol.md, synced into every agent and skill
.ai-sdlc/              # config-as-data: dor-config, quality-gate, capabilities,
                       #   workspace, _decisions/, attestations/
backlog/               # tasks/ + completed/
docs/                  # templates: prd/, design/, bugs/, product/, architecture/
                       #   (+ components/, features/), operations/
templates/             # REVIEW.md, maintain runbooks, CI workflows
```

## Testing & gates

```bash
npm install
npx jest tests/unit tests/integration      # full suite
npm run validate-schemas                    # schema + instance validation
npm run convergence-gate                    # architecture invariants
```

The **convergence gate** (`measurement/convergence-gate.js`) is the cheap CI
guardrail — it fails fast if any load-bearing invariant regresses:

1. schemas + `.ai-sdlc/` instances validate
2. the advisory promise gate never blocks (the R5/R15 guardrail)
3. Pattern C is enforced (parent tree read-only off base branch)
4. the DoR gate refuses an undecided task
5. the capability map resolves and is cross-harness-safe
6. attestation rejects reviewer/implementer collusion

The **statistical** quality check (paired Wilcoxon, promise-gate ON/OFF) runs
separately via `node measurement/mt-executor.js --promise` — used to promote a
gate from `advisory` → `soft-mandatory` → `hard-mandatory` only after it proves
non-harm.

---

## Research provenance

The design is grounded in the framework's own measured results:

| Finding | Result | Consequence |
|---|---|---|
| Feedback injection to the author | R5, d=−0.64 | never feed promise findings back to the author |
| Clean-prompt retry gate | R15 (n=30), d=−1.37 | replaced with front-loaded DoR + informed retry |
| Structured pre-action context (cxpak) | R8, d=1.82 | the dominant active ingredient — kept and centered |

So this framework **decides before dispatch** (DoR gate), enforces at
**pipeline/merge boundaries** (blocking gates, cross-harness attestation) rather
than in the author's turn, and treats promise verification as an **advisory
signal** feeding independent reviewers — not a disproven retry loop. Analysis
reports live under `measurement/`.

## License

Proprietary — Tradu. All rights reserved.
