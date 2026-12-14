// Documentation search service — the runtime behind the `docs_search` / `docs_read` MCP
// tools and the RELATED KNOWLEDGE block in the spec. It keeps the section index fresh and
// picks the best ranking available:
//
//   index    .ai-sdlc/index/docs.sqlite (local cache, gitignored) is brought up to date
//            before every search: files whose size and mtime are unchanged are skipped,
//            changed ones are re-chunked by content hash — so a doc a design or ticket
//            just wrote is searchable at once, with no reindex step
//   vectors  .ai-sdlc/index/vectors/<model>.jsonl (committed) + the local embedder
//            -> hybrid ranking; either missing -> keyword ranking, never an error
//   mode     flow.yaml search.mode: auto (default) | keyword | hybrid
//
// Every function returns plain text and never throws on a missing index or model.

const { existsSync } = require('node:fs');
const { searchDocs, searchHybrid, updateIndex, readDoc, subQueriesOf } = require('./doc-index');
const { readVectors, vectorsPath, MODEL } = require('./doc-vectors');

// A refresh is a stat pass over the doc files (~10 ms per 1,000), so it runs before every search.
const REFRESH_MS = 0;
const MAX_LIMIT = 10;
const services = new Map();

function createDocSearch(root, { mode = 'auto', dirs, dbPath, vectorsFile, refreshMs = REFRESH_MS, loadEmbedder } = {}) {
  let lastRefresh = 0;
  let embedderPromise = null;
  const opts = { dbPath, dirs };

  const refresh = () => {
    const now = Date.now();
    if (now - lastRefresh < refreshMs && existsSync(dbPath || `${root}/.ai-sdlc/index/docs.sqlite`)) return null;
    lastRefresh = now;
    return updateIndex(root, opts);
  };

  const vectorsReady = () => {
    const { map } = readVectors(vectorsFile || vectorsPath(root, MODEL), MODEL);
    return map.size > 0;
  };

  // The local embedder, loaded once; null when keyword-only is configured, the runtime or the vectors are missing.
  const embedder = async () => {
    if (mode === 'keyword' || !vectorsReady()) return null;
    if (!embedderPromise) {
      const load = loadEmbedder || (() => {
        const { embedderInstalled, createEmbedder } = require('./doc-embed');
        return embedderInstalled() ? createEmbedder() : Promise.resolve(null);
      });
      embedderPromise = Promise.resolve().then(load).catch(() => null);
    }
    return embedderPromise;
  };

  return {
    // [{ path, kind, title, heading, snippet, status, superseded, score, mode }]
    async search(query, { limit = 5, kinds, excludeKinds, subQueries = [] } = {}) {
      refresh();
      const emb = await embedder();
      const n = Math.min(Math.max(1, Number(limit) || 5), MAX_LIMIT);
      if (!emb) return searchDocs(root, query, { ...opts, limit: n, kinds, excludeKinds }).map((r) => ({ ...r, mode: 'keyword' }));
      return searchHybrid(root, query, { ...opts, vectorsFile, embedder: emb, limit: n, kinds, excludeKinds, subQueries });
    },
    read({ path, heading, maxChars } = {}) {
      refresh();
      return readDoc(root, { path, heading, dbPath, maxChars });
    },
    async close() {
      const emb = embedderPromise ? await embedderPromise : null;
      if (emb && emb.close) await emb.close();
      embedderPromise = null;
    },
  };
}

// One service per repo root for the life of the process (the MCP server).
function serviceFor(root, config = {}) {
  if (!services.has(root)) services.set(root, createDocSearch(root, config));
  return services.get(root);
}

async function closeServices() {
  for (const s of services.values()) await s.close();
  services.clear();
}

const flag = (r) => `${r.kind}${r.status ? `, ${r.status}` : ''}${r.superseded ? ', SUPERSEDED — history, not current' : ''}`;

// docs_search: ranked sections as text the agent can act on.
async function docsSearch(root, { query, kinds, limit } = {}, config = {}) {
  if (!query || !String(query).trim()) return 'Give a query: the problem in your own words, plus identifiers (field names, endpoints, DEC ids) if you know them.';
  let results;
  try {
    results = await serviceFor(root, config).search(String(query), { limit, kinds: Array.isArray(kinds) && kinds.length ? kinds : undefined });
  } catch (err) {
    return `Search failed: ${err.message}`;
  }
  if (!results.length) return `Nothing in the indexed docs matches "${query}". Try other words or identifiers; docs_read opens a known path.`;
  return [
    `Top ${results.length} for "${String(query).slice(0, 80)}" (${results[0].mode} ranking; read a section with docs_read {path, heading}):`,
    ...results.map((r, i) => `${i + 1}. ${r.path} › ${r.heading}  [${flag(r)}]\n   ${r.snippet}`),
  ].join('\n');
}

function docsRead(root, { path, heading } = {}, config = {}) {
  if (!path) return 'Give a path from a docs_search result, e.g. docs/spikes/venue-time-columns-validation.md, and optionally a heading to narrow it.';
  try {
    return serviceFor(root, config).read({ path: String(path), heading });
  } catch (err) {
    return `Read failed: ${err.message}`;
  }
}

const KNOWLEDGE_ITEMS = 5;
const KNOWLEDGE_CHARS = 6000;

// The RELATED KNOWLEDGE block for a task: sections of the repo's own docs that match its title,
// description and acceptance criteria, minus docs the spec block already carries. null when none.
async function relatedKnowledge(root, task, { exclude = [], maxItems = KNOWLEDGE_ITEMS, maxChars = KNOWLEDGE_CHARS, config = {} } = {}) {
  const fm = (task && task.frontmatter) || {};
  const acs = (task.acceptanceCriteria || []).map((a) => a.text).filter(Boolean);
  const query = [fm.title, String(task.body || '').slice(0, 1500), ...acs].filter(Boolean).join('\n');
  if (!query.trim()) return null;
  let results;
  try {
    results = await serviceFor(root, config).search(query, { limit: maxItems + exclude.length + 2, subQueries: [fm.title, ...acs].filter(Boolean), });
  } catch {
    return null;
  }
  const skip = new Set(exclude);
  const picked = results.filter((r) => !skip.has(r.path)).slice(0, maxItems);
  if (!picked.length) return null;
  const lines = picked.map((r) => `- ${r.path} › ${r.heading} [${flag(r)}]: ${r.snippet}`);
  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n…`;
  return [
    'RELATED KNOWLEDGE — sections of this repo\'s own docs that match this task (found by search, not checked by a human; SUPERSEDED ones are history). Read what applies with `docs_read`; `docs_search` finds more.',
    text,
  ].join('\n');
}

module.exports = { createDocSearch, serviceFor, closeServices, docsSearch, docsRead, relatedKnowledge, subQueriesOf };
