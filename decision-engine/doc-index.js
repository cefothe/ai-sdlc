// Documentation index — one searchable, section-level view of every PRD, design, ADR,
// bug report, spike, guide, plan and architecture doc in a repo. Agents were handed
// the few docs a per-module matcher happened to pick (measured right about half the
// time on premia_v3) and could not ask "what do we know about X".
//
// A local SQLite file (`node:sqlite`, FTS5) holds one row per section: the heading
// path, the text and the normalised identifiers it names (`closed_time`,
// `x-ratelimit-cost`, `/candlesticks`). It is a CACHE: rebuilt from the markdown and
// the ADR yaml at any time, updated incrementally by content hash, never committed.
//
// Ranking: BM25 over title / heading / body / identifiers, identifiers weighted
// highest (they separate a real match from prose words), documents scored by their
// best sections, superseded docs demoted.

const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs');
const { dirname, join, relative, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const yaml = require('js-yaml');

const DEFAULT_DIRS = ['docs', join('.ai-sdlc', '_decisions')];
const DEFAULT_DB = join('.ai-sdlc', 'index', 'docs.sqlite');
const SCHEMA_VERSION = '3';
const MAX_FILE_BYTES = 1500000;
const MAX_DEPTH = 6;
const MAX_SECTION_CHARS = 1800;
const MIN_SECTION_CHARS = 40;
const MAX_QUERY_TERMS = 60;
const SECTION_POOL = 60;
const DEMOTED_STATUS_RE = /^(superseded|deprecated|archived|rejected|withdrawn)$/;
const SUPERSEDED_FACTOR = 0.4;
// bm25() column weights, in column order: title, heading, body, ids.
const BM25_WEIGHTS = [2.0, 3.0, 1.0, 5.0];

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
// A section's identity for vectors: its content, not its path, so a moved doc keeps its vectors.
const sectionHash = (title, heading, text) => sha1(`${title}\n${heading}\n${text}`);
// What gets embedded for a section.
const embedText = (title, heading, text) => `${title}\n${heading}\n${text}`.slice(0, 2400);

function termsOf(text) {
  const { terms } = require('./decisions');
  const words = String(text || '').toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || [];
  return [...new Set(words.filter((w) => terms(w).has(w)))];
}

// Identifiers: snake_case, kebab-case, dotted names, URL paths and DEC ids, normalised to
// lowercase alphanumerics so the tokenizer cannot split them ("closed_time" -> "closedtime").
const IDENT_RE = /[A-Za-z][A-Za-z0-9]*(?:[_.-][A-Za-z0-9]+)+|\/[A-Za-z][A-Za-z0-9_{}/-]{3,}|\bDEC-\d{4}\b/g;
function identifiersOf(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(IDENT_RE)) {
    const id = m[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (id.length >= 5 && !/^\d+$/.test(id)) out.add(id);
  }
  return [...out];
}

// ---------------------------------------------------------------- chunking

function parseFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: {}, body: md };
  try {
    const fm = yaml.load(m[1]);
    return { frontmatter: fm && typeof fm === 'object' && !Array.isArray(fm) ? fm : {}, body: m[2] };
  } catch {
    return { frontmatter: {}, body: m[2] };
  }
}

// Split an over-long section on blank lines into pieces of at most MAX_SECTION_CHARS.
function splitLong(text) {
  if (text.length <= MAX_SECTION_CHARS) return [text];
  const pieces = [];
  let cur = '';
  for (const para of text.split(/\n\s*\n/)) {
    if (cur && cur.length + para.length + 2 > MAX_SECTION_CHARS) { pieces.push(cur); cur = ''; }
    if (para.length > MAX_SECTION_CHARS) {
      for (let i = 0; i < para.length; i += MAX_SECTION_CHARS) pieces.push(para.slice(i, i + MAX_SECTION_CHARS));
    } else {
      cur = cur ? `${cur}\n\n${para}` : para;
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

// Markdown -> { title, status, supersededBy, sections: [{ heading, text }] }.
function chunkMarkdown(md, fallbackTitle) {
  const { frontmatter, body } = parseFrontmatter(md);
  const stripped = body.replace(/```mermaid[\s\S]*?```/g, '');
  const title = ((stripped.match(/^#\s+(.+)$/m) || [])[1] || fallbackTitle).trim();
  const stack = [];
  const sections = [];
  let buf = [];
  let fence = false;
  const flush = () => {
    const text = buf.join('\n').trim();
    buf = [];
    if (text.length < MIN_SECTION_CHARS) return;
    const heading = stack.filter(Boolean).join(' > ') || title;
    for (const piece of splitLong(text)) sections.push({ heading, text: piece });
  };
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (h) {
      flush();
      stack.length = h[1].length - 1;
      stack[h[1].length - 1] = h[2];
      continue;
    }
    buf.push(line);
  }
  flush();
  return {
    title,
    status: String(frontmatter.status || '').toLowerCase(),
    supersededBy: String(frontmatter.supersededBy || ''),
    sections,
  };
}

// An ADR (.ai-sdlc/_decisions/DEC-NNNN.yaml) as one doc: summary, context, rationale, consequences, options.
function chunkDecision(text, fallbackTitle) {
  const { adrSectionText } = require('./decisions');
  const d = yaml.load(text) || {};
  const id = (d.metadata || {}).id || fallbackTitle;
  const spec = d.spec || {};
  const summary = String(spec.summary || '').replace(/\s+/g, ' ').trim();
  const sections = [{ heading: 'Decision', text: `${id}: ${summary}` }];
  for (const k of ['context', 'rationale', 'consequences']) {
    const t = adrSectionText(d, k);
    if (t) sections.push({ heading: k[0].toUpperCase() + k.slice(1), text: String(t) });
  }
  const opts = (spec.options || []).map((o) => `${o.id}: ${String(o.description || '').replace(/\s+/g, ' ').trim()}`).join('\n');
  if (opts) sections.push({ heading: 'Options', text: opts });
  const lifecycle = String((d.status || {}).lifecycle || '').toLowerCase();
  return {
    title: `${id}: ${summary.slice(0, 100)}`,
    status: lifecycle,
    supersededBy: String((d.status || {}).supersededBy || ''),
    sections: sections.filter((s) => s.text.length >= MIN_SECTION_CHARS),
  };
}

// ---------------------------------------------------------------- store

function dbFile(root, dbPath) {
  return dbPath ? resolve(dbPath) : join(resolve(root), DEFAULT_DB);
}

function openDb(root, dbPath) {
  const file = dbFile(root, dbPath);
  mkdirSync(dirname(file), { recursive: true });
  // The sqlite file is a rebuildable cache; the committed artifact is vectors/*.jsonl beside it.
  if (!dbPath) {
    const ignore = join(dirname(file), '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '# rebuildable cache — the vectors/ directory is committed\ndocs.sqlite*\n');
  }
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS docs (path TEXT PRIMARY KEY, kind TEXT, title TEXT, status TEXT, superseded_by TEXT, hash TEXT, mtime INTEGER, size INTEGER);
    CREATE TABLE IF NOT EXISTS sections (id INTEGER PRIMARY KEY, doc_path TEXT NOT NULL, idx INTEGER, heading TEXT, text TEXT, hash TEXT);
    CREATE INDEX IF NOT EXISTS sections_doc ON sections(doc_path);
    CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(title, heading, body, ids, tokenize = 'porter unicode61');
  `);
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema');
  if (row && row.value !== SCHEMA_VERSION) {
    db.exec('DELETE FROM sections; DELETE FROM docs; DELETE FROM fts;');
  }
  db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('schema', SCHEMA_VERSION);
  return db;
}

function kindOf(path) {
  if (path.startsWith('.ai-sdlc/_decisions/')) return 'adr';
  const m = path.match(/^docs\/([^/]+)\//);
  return m ? m[1] : 'doc';
}

// Documentation files under the dirs: repo-relative paths, sorted.
function listDocFiles(root, dirs = DEFAULT_DIRS) {
  const base = resolve(root);
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(full, depth + 1);
      } else if (e.isFile() && /\.(md|ya?ml)$/i.test(e.name) && (/\.md$/i.test(e.name) || relative(base, full).includes('_decisions'))) {
        out.push(relative(base, full).split('\\').join('/'));
      }
    }
  };
  for (const d of dirs) {
    const full = resolve(base, d);
    if (full.startsWith(base) && existsSync(full)) walk(full, 0);
  }
  return out.sort();
}

// Bring the index up to date: only files whose content hash changed are re-chunked.
// Returns { docs, sections, added, updated, removed, unchanged, ms }.
function updateIndex(root, { dbPath, dirs = DEFAULT_DIRS } = {}) {
  const started = Date.now();
  const db = openDb(root, dbPath);
  const stats = { docs: 0, sections: 0, added: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0 };
  try {
    const known = new Map(db.prepare('SELECT path, hash, mtime, size FROM docs').all().map((r) => [r.path, r]));
    const seen = new Set();
    const delSections = db.prepare('SELECT id FROM sections WHERE doc_path = ?');
    const delFts = db.prepare('DELETE FROM fts WHERE rowid = ?');
    const delRows = db.prepare('DELETE FROM sections WHERE doc_path = ?');
    const delDoc = db.prepare('DELETE FROM docs WHERE path = ?');
    const insDoc = db.prepare('INSERT OR REPLACE INTO docs(path, kind, title, status, superseded_by, hash, mtime, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const insTouch = db.prepare('UPDATE docs SET mtime = ?, size = ? WHERE path = ?');
    const insSec = db.prepare('INSERT INTO sections(doc_path, idx, heading, text, hash) VALUES (?, ?, ?, ?, ?)');
    const insFts = db.prepare('INSERT INTO fts(rowid, title, heading, body, ids) VALUES (?, ?, ?, ?, ?)');
    const drop = (path) => {
      for (const r of delSections.all(path)) delFts.run(r.id);
      delRows.run(path);
      delDoc.run(path);
    };

    db.exec('BEGIN');
    try {
      for (const path of listDocFiles(root, dirs)) {
        seen.add(path);
        const full = resolve(root, path);
        const st = statSync(full);
        if (st.size > MAX_FILE_BYTES) { stats.skipped++; continue; }
        const prev = known.get(path);
        const mtime = Math.floor(st.mtimeMs);
        // A file whose size and modification time are unchanged is not even read: a refresh is a stat pass.
        if (prev && prev.mtime === mtime && prev.size === st.size) { stats.unchanged++; continue; }
        const text = readFileSync(full, 'utf8');
        const hash = sha1(text);
        if (prev && prev.hash === hash) {
          insTouch.run(mtime, st.size, path);
          stats.unchanged++;
          continue;
        }
        const fallback = path.replace(/^.*\//, '').replace(/\.(md|ya?ml)$/i, '');
        let chunked;
        try {
          chunked = /\.md$/i.test(path) ? chunkMarkdown(text, fallback) : chunkDecision(text, fallback);
        } catch {
          stats.skipped++;
          continue;
        }
        if (prev) { drop(path); stats.updated++; } else stats.added++;
        insDoc.run(path, kindOf(path), chunked.title, chunked.status, chunked.supersededBy, hash, mtime, st.size);
        chunked.sections.forEach((s, i) => {
          const r = insSec.run(path, i, s.heading, s.text, sectionHash(chunked.title, s.heading, s.text));
          insFts.run(Number(r.lastInsertRowid), chunked.title, s.heading, s.text, identifiersOf(`${chunked.title} ${s.heading} ${s.text}`).join(' '));
        });
      }
      for (const path of known.keys()) {
        if (!seen.has(path)) { drop(path); stats.removed++; }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    stats.docs = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
    stats.sections = db.prepare('SELECT COUNT(*) AS n FROM sections').get().n;
  } finally {
    db.close();
  }
  return { ...stats, ms: Date.now() - started };
}

// ---------------------------------------------------------------- search

function ftsQuery(text) {
  const words = termsOf(text).slice(0, MAX_QUERY_TERMS);
  const ids = identifiersOf(text).slice(0, MAX_QUERY_TERMS);
  const parts = [...words.map((w) => `"${w}"`), ...ids.map((i) => `ids:"${i}"`)];
  return parts.length ? parts.join(' OR ') : null;
}

const snippetOf = (text) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > 240 ? `${t.slice(0, 240)}…` : t;
};

const DEMOTED = (r) => DEMOTED_STATUS_RE.test(r.status) || !!r.superseded_by;

// Roll section scores up to documents: best section + 0.3 x the second best, superseded docs demoted.
// rows: [{ doc_path, heading, text, kind, title, status, superseded_by, score }] in any order.
function rollUp(rows, { limit, kinds, excludeKinds }) {
  const byDoc = new Map();
  for (const r of rows) {
    if ((kinds && !kinds.includes(r.kind)) || (excludeKinds && excludeKinds.includes(r.kind))) continue;
    const e = byDoc.get(r.doc_path) || { path: r.doc_path, kind: r.kind, title: r.title, status: r.status, superseded: DEMOTED(r), rows: [] };
    e.rows.push(r);
    byDoc.set(r.doc_path, e);
  }
  return [...byDoc.values()]
    .map((e) => {
      const sorted = e.rows.sort((a, b) => b.score - a.score);
      const raw = sorted[0].score + 0.3 * (sorted[1] ? sorted[1].score : 0);
      return { path: e.path, kind: e.kind, title: e.title, heading: sorted[0].heading, snippet: snippetOf(sorted[0].text), status: e.status, superseded: e.superseded, score: +(e.superseded ? raw * SUPERSEDED_FACTOR : raw).toFixed(3) };
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

const SECTION_COLUMNS = 's.id, s.doc_path, s.heading, s.text, s.hash, d.kind, d.title, d.status, d.superseded_by';

// Keyword (BM25) section hits for the query, best first, each with `score`.
function keywordSections(db, query, pool) {
  const match = ftsQuery(query);
  if (!match) return [];
  return db.prepare(`
    SELECT ${SECTION_COLUMNS}, -bm25(fts, ${BM25_WEIGHTS.join(', ')}) AS score
    FROM fts JOIN sections s ON s.id = fts.rowid JOIN docs d ON d.path = s.doc_path
    WHERE fts MATCH ? ORDER BY score DESC LIMIT ?
  `).all(match, pool);
}

// Documents best matching the query text, best first (keyword ranking):
// [{ path, kind, title, heading, score, snippet, status, superseded }].
function searchDocs(root, query, { dbPath, limit = 5, kinds, excludeKinds } = {}) {
  const file = dbFile(root, dbPath);
  if (!ftsQuery(query) || !existsSync(file)) return [];
  const db = openDb(root, dbPath);
  try {
    return rollUp(keywordSections(db, query, SECTION_POOL * (excludeKinds || kinds ? 4 : 1)), { limit, kinds, excludeKinds });
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- vectors

// Embed every section that has no vector yet and write the vectors file (checkpointed so an
// interrupted run keeps its work). `gc` drops vectors no section references any more.
// embedder: { embedDocs(texts) -> Float32Array[] }. Returns { total, embedded, reused, dropped, ms }.
async function embedIndex(root, { dbPath, vectorsFile, embedder, gc = false, onProgress, checkpoint = 1000 } = {}) {
  const { readVectors, writeVectors, quantize, vectorsPath } = require('./doc-vectors');
  const started = Date.now();
  const file = vectorsFile || vectorsPath(root, embedder.model);
  const { map } = readVectors(file, embedder.model);
  const db = openDb(root, dbPath);
  let rows;
  try {
    rows = db.prepare('SELECT s.hash, d.title, s.heading, s.text FROM sections s JOIN docs d ON d.path = s.doc_path').all();
  } finally {
    db.close();
  }
  const unique = new Map(rows.map((r) => [r.hash, r]));
  const missing = [...unique.values()].filter((r) => !map.has(r.hash));
  let done = 0;
  for (let i = 0; i < missing.length; i += checkpoint) {
    const batch = missing.slice(i, i + checkpoint);
    const vecs = await embedder.embedDocs(batch.map((r) => embedText(r.title, r.heading, r.text)));
    batch.forEach((r, j) => map.set(r.hash, quantize(vecs[j])));
    done += batch.length;
    writeVectors(file, map, embedder.model);
    if (onProgress) onProgress({ done, of: missing.length });
  }
  let dropped = 0;
  if (gc) {
    for (const h of [...map.keys()]) if (!unique.has(h)) { map.delete(h); dropped++; }
    writeVectors(file, map, embedder.model);
  } else if (!missing.length && !existsSync(file)) {
    writeVectors(file, map, embedder.model);
  }
  return { total: unique.size, embedded: missing.length, reused: unique.size - missing.length, dropped, ms: Date.now() - started };
}

const RRF_K = 60;
const MAX_SUBQUERIES = 6;

// The query text plus its lead (the title of a task or bug is its densest part), unless caller-supplied.
function subQueriesOf(query, extra = []) {
  const q = String(query || '').trim();
  const list = [q.slice(0, 1200)];
  if (q.length > 400) list.push(q.slice(0, 300));
  return [...list, ...extra.map((e) => String(e).slice(0, 600))].filter(Boolean).slice(0, MAX_SUBQUERIES);
}

// Hybrid search: keyword and vector rankings of SECTIONS fused by reciprocal rank, then rolled up to documents.
// Falls back to keyword ranking when there is no embedder or no compatible vectors.
// embedder: { embedQueries(texts) -> Float32Array[], model }. Returns the same rows as searchDocs, plus `mode`.
async function searchHybrid(root, query, { dbPath, vectorsFile, embedder, limit = 5, kinds, excludeKinds, subQueries = [], mode = 'hybrid', weights = {} } = {}) {
  const file = dbFile(root, dbPath);
  if (!existsSync(file)) return [];
  const { readVectors, vectorsPath, quantize, cosine } = require('./doc-vectors');
  const db = openDb(root, dbPath);
  try {
    const pool = SECTION_POOL * (excludeKinds || kinds ? 4 : 1);
    const keyword = mode === 'vector' ? [] : keywordSections(db, query, pool);
    const vectors = embedder ? readVectors(vectorsFile || vectorsPath(root, embedder.model), embedder.model).map : new Map();
    if (!embedder || !vectors.size) return rollUp(mode === 'vector' ? keywordSections(db, query, pool) : keyword, { limit, kinds, excludeKinds }).map((r) => ({ ...r, mode: 'keyword' }));

    const queries = (await embedder.embedQueries(subQueriesOf(query, subQueries))).map(quantize);
    const all = db.prepare(`SELECT ${SECTION_COLUMNS} FROM sections s JOIN docs d ON d.path = s.doc_path`).all();
    const scored = [];
    for (const r of all) {
      const v = vectors.get(r.hash);
      if (!v) continue;
      let best = -1;
      for (const q of queries) best = Math.max(best, cosine(q, v));
      scored.push({ r, sim: best });
    }
    scored.sort((a, b) => b.sim - a.sim);
    const fused = new Map();
    const meta = new Map();
    const wk = weights.keyword === undefined ? 1 : weights.keyword;
    const wv = weights.vector === undefined ? 1 : weights.vector;
    keyword.forEach((r, i) => { fused.set(r.id, wk / (RRF_K + i + 1)); meta.set(r.id, r); });
    scored.slice(0, pool).forEach(({ r }, i) => {
      fused.set(r.id, (fused.get(r.id) || 0) + wv / (RRF_K + i + 1));
      if (!meta.has(r.id)) meta.set(r.id, r);
    });
    const rows = [...fused.entries()].map(([id, f]) => ({ ...meta.get(id), score: f * 1000 }));
    return rollUp(rows, { limit, kinds, excludeKinds }).map((r) => ({ ...r, mode }));
  } finally {
    db.close();
  }
}

// One doc's sections (optionally those whose heading path contains `heading`), as text.
function readDoc(root, { path, heading, dbPath, maxChars = 16000 } = {}) {
  const file = dbFile(root, dbPath);
  if (!path || !existsSync(file)) return `No indexed doc ${path || ''}`.trim();
  const db = openDb(root, dbPath);
  try {
    const rows = db.prepare('SELECT heading, text FROM sections WHERE doc_path = ? ORDER BY idx').all(String(path));
    const picked = heading ? rows.filter((r) => r.heading.toLowerCase().includes(String(heading).toLowerCase())) : rows;
    if (!picked.length) return `No section of ${path} matches "${heading || ''}".`;
    const text = picked.map((r) => `## ${r.heading}\n${r.text}`).join('\n\n');
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated — open ${path}]` : text;
  } finally {
    db.close();
  }
}

module.exports = { updateIndex, searchDocs, searchHybrid, embedIndex, subQueriesOf, sectionHash, embedText, readDoc, listDocFiles, parseFrontmatter, chunkMarkdown, chunkDecision, identifiersOf, termsOf, ftsQuery, DEFAULT_DIRS, DEFAULT_DB };

// CLI: node decision-engine/doc-index.js update | embed [--gc] | check | search "<query>" [--db <file>] [--limit N]
if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  (async () => {
    const dbPath = flag('db');
    if (cmd === 'update') {
      console.log(JSON.stringify(updateIndex(process.cwd(), { dbPath }), null, 2));
    } else if (cmd === 'search' && rest[0]) {
      for (const r of searchDocs(process.cwd(), rest[0], { dbPath, limit: Number(flag('limit')) || 5 })) {
        console.log(`${r.score}\t${r.path}\t${r.heading}${r.superseded ? '\t(superseded)' : ''}`);
      }
    } else if (cmd === 'embed') {
      const { createEmbedder } = require('./doc-embed');
      updateIndex(process.cwd(), { dbPath });
      const embedder = await createEmbedder();
      try {
        const r = await embedIndex(process.cwd(), { dbPath, embedder, gc: rest.includes('--gc'), onProgress: ({ done, of }) => console.log(`embedded ${done}/${of}`) });
        console.log(JSON.stringify(r, null, 2));
      } finally {
        await embedder.close();
      }
    } else if (cmd === 'check') {
      // CI: every current section has a vector in the committed file (no model needed).
      const { readVectors, vectorsPath, MODEL } = require('./doc-vectors');
      updateIndex(process.cwd(), { dbPath });
      const { map, compatible } = readVectors(vectorsPath(process.cwd()), MODEL);
      const db = openDb(process.cwd(), dbPath);
      let hashes;
      try { hashes = new Set(db.prepare('SELECT hash FROM sections').all().map((r) => r.hash)); } finally { db.close(); }
      const missing = [...hashes].filter((h) => !map.has(h)).length;
      console.log(JSON.stringify({ sections: hashes.size, vectors: map.size, missing, compatible }));
      process.exit(missing || !compatible ? 2 : 0);
    } else {
      console.error('usage: doc-index update | embed [--gc] | check | search "<query>" [--db <file>] [--limit N]');
      process.exit(1);
    }
  })().catch((err) => {
    console.error(`doc-index failed: ${err.message}`);
    process.exit(1);
  });
}
