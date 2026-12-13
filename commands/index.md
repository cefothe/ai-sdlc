---
description: Build or refresh the documentation search index and its committed vectors (docs_search / docs_read) — one-time model setup, then incremental
argument-hint: (none)
allowed-tools: Bash, Read
---

# /ai-sdlc:index — documentation search index

`docs_search` / `docs_read` (ai-sdlc-context MCP) and the RELATED KNOWLEDGE block in every
spec read ONE index of the repo's docs: PRDs, designs, ADRs, bugs, spikes, guides, plans,
architecture. Keyword ranking works with no setup. Vectors add semantic matching (a task
saying "throttle by cost" finds a spike saying "x-ratelimit-cost 50").

| Piece | Where | Committed? |
|---|---|---|
| Section index (SQLite, FTS5) | `.ai-sdlc/index/docs.sqlite` | No — rebuildable cache, ignores itself |
| Section vectors (int8, one line each, keyed by content hash) | `.ai-sdlc/index/vectors/<model>.jsonl` | **Yes** — sorted, diffable, merge-friendly |
| Embedding runtime + model (local, ~0.5 GB) | `~/.cache/ai-sdlc/embedder` (or `AI_SDLC_EMBEDDER_DIR`) | No — installed once per machine |

## When to run it
**Never by hand for keyword search.** The index refreshes itself before every `docs_search`, `docs_read` and spec build:
unchanged files are skipped on size and modification time (a stat pass, ~20 ms at 1,100 docs), changed ones are
re-chunked, so a design, ADR or ticket just written is searchable on the next call. No step in `new`, `design`,
`execute` or `bug` needs to reindex. Only the optional vectors (hybrid mode) need an explicit `embed`, committed
with the docs change.

## Steps
1. **Once per machine** (skip for keyword-only): `node "${CLAUDE_PLUGIN_ROOT}/decision-engine/doc-embed.js" install`.
2. **Refresh** (any time, incremental by content hash; seconds): `node "${CLAUDE_PLUGIN_ROOT}/decision-engine/doc-index.js" update`.
3. **Embed new/changed sections** and commit the vectors file with the docs change:
   `node "${CLAUDE_PLUGIN_ROOT}/decision-engine/doc-index.js" embed` (first run on ~13k sections takes minutes;
   later runs embed only what changed). `embed --gc` drops vectors no section references — run it
   occasionally, not on every pass, so history stays quiet.
4. **Check** (CI): `node "${CLAUDE_PLUGIN_ROOT}/decision-engine/doc-index.js" check` exits 2 when a current
   section has no vector or the file belongs to another model. It needs no model.
5. **Measure** a repo's retrieval quality: `node "${CLAUDE_PLUGIN_ROOT}/measurement/retrieval-eval.js" <repo> [--embeddings]`.

`flow.yaml` `search.mode`: `keyword` (default), `hybrid` / `auto` (hybrid when vectors and the runtime exist, else keyword);
`AI_SDLC_DOCS_MODE` overrides it. **Default is keyword on evidence:** on premia_v3 (338 cases) hybrid
matched keyword within 0-3 points (hit@5 82% vs 82%, designs worse); embed only to experiment. Nothing leaves the machine.
