---
status: draft            # draft | approved
feature: ''              # kebab slug; matches the task's specRef.featureId
relatedPrd: ''           # docs/prd/<slug>.md
relatedAdrs: []          # [DEC-0001, DEC-0002, ...] — the atomic decisions in this design
architecture: docs/architecture/overview.md   # the system map this design is written against (required when it exists)
designStyle: v2        # v2 = identifier walkthrough + a reason on every Decisions line + external-contract evidence + the design interview (enforced); omit for legacy designs
priorArt: required            # required = the Prior art section is enforced | none = the change introduces no new approach (opt-out)
externalContracts: required   # required = the design calls a system it does not own (External contracts section enforced) | none = nothing external is called
featureArchitecture: docs/architecture/features/<feature>.md   # the high-level, cross-service view this design details
---

# Design: <Feature Name>

> The technical **how**, in detail. The feature architecture
> (docs/architecture/features/<feature>.md) is the high-level, cross-service view of
> this feature — which components take part, how they interact, over which
> contracts; this doc goes one level down, inside those components. It is also
> the artifact the PRD (what/why) and the atomic ADRs (individual decisions) sit between: it holds the full schema,
> module boundaries, and data flow. Produced by the design stage; every `##`
> section below is REQUIRED and enforced by `design-gate.js`. Keep decisions
> atomic in ADRs (linked from the Decisions section) — do NOT inline decision
> debates here; reference them.
>
> This doc is handed to the implementer and reviewers verbatim, so the gate
> enforces substance: every section >= 30 chars; Data model has DDL / a schema
> code block / a field table; Interfaces names concrete signatures, endpoints,
> flags or env vars; Data flow states failure/retry behaviour; Test strategy
> maps every PRD acceptance criterion (AC1..ACn); every linked ADR records
> context, rationale, consequences and >= 2 described options; and, when the repo
> has docs/architecture/overview.md, the design references it and names the
> components it touches (or declares a new one), its feature architecture exists and
> is valid, and it changes only the components that feature architecture lists. Diagrams are required too: a component
> diagram (Architecture), a sequence diagram with the failure path (Data flow) and an ER
> diagram (Data model) as fenced mermaid blocks — drawn by the doc's author with the mermaid-diagrams skill.

## Context
<The problem and constraints (link the PRD). What this design must satisfy; assumptions.>

## Architecture
<A mermaid flowchart (component diagram) of the components this design changes and the contracts between them — required. Go one level below the feature architecture: show the modules/types inside each component that change.>
<Which components from docs/architecture/overview.md this design changes (by their names there), and how they connect — through which existing integration contracts. A component, contract or data owner that does not exist yet is declared "New component: <name>" with its responsibility and code location, and added to the architecture overview in the same change. Honor its invariants; call out any you must bend and why.>

## Prior art
<REQUIRED (designStyle v2) before the way is chosen: how similar problems are ALREADY solved — by others and by us. Research it (web, vendor reference clients, papers) and search this repo for the sibling implementation (another venue, service or feature that does the same job). One row per precedent; each says what we take AND what we reject and why. >= 2 external and >= 1 internal, or a line `No external precedent: searched <queries, sources>` / `No internal precedent: searched <paths, queries>`. Enforced by design-gate; internal Evidence paths must exist in the repo.>

| Precedent | Kind | What it does | We take | We reject (and why) | Evidence |
|---|---|---|---|---|---|
| <NautilusTrader execution engine> | external | <order state machine with venue-reported ids> | <reconcile by venue order id, not client id> | <its in-memory cache: ours must survive a restart> | <https://nautilustrader.io/docs/...> |
| <hummingbot connector rate limits> | external | <weighted token bucket per endpoint> | <cost per endpoint, not per request> | <its global lock: it serialises venues> | <https://hummingbot.org/...> |
| <Kalshi client pacing> | internal | <host limiter gates every Kalshi request> | <the shared gate and its 429 breaker> | <one token per request: wrong for weighted endpoints> | <internal/venue/hostlimit/gate.go> |

## External contracts
<REQUIRED when the design calls a system it does not own (venue API, vendor feed, webhook, SDK); with `externalContracts: none` in the frontmatter, delete this section. One row per external call, filled from the vendor docs AND a live probe — never from memory. Enforced by design-gate.>

| Call | Auth | Rate limit / cost | Pagination | Nullable / optional fields | Errors | Verified |
|---|---|---|---|---|---|---|
| <GET /v2/markets> | <API key header> | <200 tokens/s, this call costs 10 (x-ratelimit-cost header)> | <cursor, 1000 per page> | <closed_time absent while open; mu null on Pro tier> | <429 no penalty; 500 on bad key> | <2026-12-04 curl probe, headers + 3 sample responses (docs/spikes/<file>.md)> |

A row that only links a spike (`AISDLC-NNNN`, `docs/spikes/…`) is provisional: it is reported, and the design stays provisional until the spike lands. A row marked assumed / unverified / TBD blocks the design.

## Data model
<A mermaid erDiagram of the entities and their relationships — required unless "N/A — no persisted state".>
<The detailed schema — tables, columns, types, keys, indexes, constraints. Real DDL, not prose. This is the "detailed proposed database schema".>
<For any normalization/integration feature, lead with the **canonical entity model** (entities, fields, keys, relationships) and an explicit **field-mapping table**: each source's REAL field (from the grounded spec — not an assumed shape) → the canonical field, with type/unit conversions and how absent fields are represented. The canonical model is derived here from the real source contracts; if a source field is unverified, mark it and link the de-risking spike. The DDL below realizes this model in the chosen datastore.>

## Interfaces
<External surfaces with concrete signatures: endpoint paths + request/response shapes, function/module signatures, CLI flags, env vars, message formats, third-party endpoints. Prefer a table or code block.>

## Data flow
<A mermaid sequenceDiagram of the main flow, including its failure/retry path — required.>
<How data moves through the system end to end; the sequence of stages; and for each stage what happens on failure (error handling, retries/backoff, timeouts, idempotency, rollback).>

## Identifier walkthrough
<REQUIRED when the design generates an identifier or idempotency key (a client ref, dedup key, correlation id); otherwise delete this section. Enforced by design-gate.>
- Generated by: <the component that creates it>
- Generated when: <the step, and the transaction it is persisted in, relative to the external call>
- Verified: <yes — source (doc/spec/test) | NO — spike S<n> settles it>

| Part | Why |
|---|---|
| <segment 1 of the format> | <what breaks without it> |
| <segment 2> | <...> |

| Scenario | Identifier used | Outcome |
|---|---|---|
| First send | <ref, attempt 1> | <accepted> |
| Crash after commit, before send | <same ref> | <re-sent on restart, one order> |
| Crash after send, answer lost | <same ref> | <counterparty returns the original; no duplicate> |
| Terminal rejection | <ref with next attempt> | <new order, old one is dead> |

## Decisions
<Link every atomic architectural decision as an ADR: `DEC-NNNN — what, because <reason>`, one line each; a line without a reason fails the gate. One ADR decides ONE thing (no ";"-chained clauses); an ADR that defines a format has a "## Why each part" section; medium/low-confidence ADRs have "## Assumptions". The debate/options/consequences live in the ADR, not here. Each linked ADR must record context, rationale (>= 60 chars), consequences and >= 2 options that each say why they won or lost.>

## Design interview
<REQUIRED (designStyle v2). Ask the operator with AskUserQuestion BEFORE locking the ADRs and record each answer in their words — an agent cannot answer for them. Enforced by design-gate: why / alternatives / failure cost, plus the assumed outside behaviour when the design is external.>

| Question | Answer | Answered by | Date |
|---|---|---|---|
| Why are we building this, and what does the business get from it? | <the operator's answer, >= 20 chars> | <name> | <YYYY-MM-DD> |
| Which alternatives did we consider, and why did they lose? | <answer> | <name> | <YYYY-MM-DD> |
| What does a wrong or failed outcome cost (money, trust, an incident)? | <answer> | <name> | <YYYY-MM-DD> |
| What have we or others already built that solves this, and what did we learn from it? | <answer> | <name> | <YYYY-MM-DD> |
| Which behaviour of the outside systems are we assuming, and has the operator seen it work? | <answer> | <name> | <YYYY-MM-DD> |

## Risks
<The things most likely to go wrong, and the mitigation or spike that de-risks them.>

## Test strategy
<How each layer is verified: unit (pure logic), integration (real deps), smoke/coverage tied to the PRD success metrics. Map EVERY PRD acceptance criterion by number:>
- AC1 — <test layer + what proves it>
- AC2 — <test layer + what proves it>
