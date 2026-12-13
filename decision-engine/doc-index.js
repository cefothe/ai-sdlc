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
const { existsSync, mkdirSync, readFileSync, readdirSync, statSync } = require('node:fs');
const { dirname, join, relative, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const yaml = require('js-yaml');

const DEFAULT_DIRS = ['docs', join('.ai-sdlc', '_decisions')];
const DEFAULT_DB = join('.ai-sdlc', 'index', 'docs.sqlite');
const SCHEMA_VERSION = '1';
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
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS docs (path TEXT PRIMARY KEY, kind TEXT, title TEXT, status TEXT, superseded_by TEXT, hash TEXT, mtime INTEGER);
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
    const known = new Map(db.prepare('SELECT path, hash FROM docs').all().map((r) => [r.path, r.hash]));
    const seen = new Set();
    const delSections = db.prepare('SELECT id FROM sections WHERE doc_path = ?');
    const delFts = db.prepare('DELETE FROM fts WHERE rowid = ?');
    const delRows = db.prepare('DELETE FROM sections WHERE doc_path = ?');
    const delDoc = db.prepare('DELETE FROM docs WHERE path = ?');
    const insDoc = db.prepare('INSERT OR REPLACE INTO docs(path, kind, title, status, superseded_by, hash, mtime) VALUES (?, ?, ?, ?, ?, ?, ?)');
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
        const size = statSync(full).size;
        if (size > MAX_FILE_BYTES) { stats.skipped++; continue; }
        const text = readFileSync(full, 'utf8');
        const hash = sha1(text);
        if (known.get(path) === hash) { stats.unchanged++; continue; }
        const fallback = path.replace(/^.*\//, '').replace(/\.(md|ya?ml)$/i, '');
        let chunked;
        try {
          chunked = /\.md$/i.test(path) ? chunkMarkdown(text, fallback) : chunkDecision(text, fallback);
        } catch {
          stats.skipped++;
          continue;
        }
        if (known.has(path)) { drop(path); stats.updated++; } else stats.added++;
        insDoc.run(path, kindOf(path), chunked.title, chunked.status, chunked.supersededBy, hash, Math.floor(statSync(full).mtimeMs));
        chunked.sections.forEach((s, i) => {
          const r = insSec.run(path, i, s.heading, s.text, sha1(`${path}\n${s.heading}\n${s.text}`));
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

// Documents best matching the query text, best first:
// [{ path, kind, title, heading, score, snippet, status, superseded }].
function searchDocs(root, query, { dbPath, limit = 5, kinds, excludeKinds } = {}) {
  const match = ftsQuery(query);
  if (!match) return [];
  const file = dbFile(root, dbPath);
  if (!existsSync(file)) return [];
  const db = openDb(root, dbPath);
  try {
    const rows = db.prepare(`
      SELECT s.id, s.doc_path, s.heading, s.text, d.kind, d.title, d.status, d.superseded_by,
             -bm25(fts, ${BM25_WEIGHTS.join(', ')}) AS score
      FROM fts JOIN sections s ON s.id = fts.rowid JOIN docs d ON d.path = s.doc_path
      WHERE fts MATCH ? ORDER BY score DESC LIMIT ?
    `).all(match, SECTION_POOL * (excludeKinds || kinds ? 4 : 1));
    const byDoc = new Map();
    for (const r of rows) {
      if ((kinds && !kinds.includes(r.kind)) || (excludeKinds && excludeKinds.includes(r.kind))) continue;
      const demoted = DEMOTED_STATUS_RE.test(r.status) || !!r.superseded_by;
      const entry = byDoc.get(r.doc_path) || { path: r.doc_path, kind: r.kind, title: r.title, status: r.status, superseded: demoted, scores: [], best: null };
      entry.scores.push(r.score);
      if (!entry.best) entry.best = r;
      byDoc.set(r.doc_path, entry);
    }
    return [...byDoc.values()]
      .map((e) => {
        const [s1 = 0, s2 = 0] = e.scores;
        const raw = s1 + 0.3 * s2;
        return { path: e.path, kind: e.kind, title: e.title, heading: e.best.heading, snippet: snippetOf(e.best.text), status: e.status, superseded: e.superseded, score: +(e.superseded ? raw * SUPERSEDED_FACTOR : raw).toFixed(3) };
      })
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, limit);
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

module.exports = { updateIndex, searchDocs, readDoc, listDocFiles, parseFrontmatter, chunkMarkdown, chunkDecision, identifiersOf, termsOf, ftsQuery, DEFAULT_DIRS, DEFAULT_DB };

// CLI: node decision-engine/doc-index.js update|search "<query>" [--db <file>] [--limit N]
if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  try {
    if (cmd === 'update') {
      console.log(JSON.stringify(updateIndex(process.cwd(), { dbPath: flag('db') }), null, 2));
    } else if (cmd === 'search' && rest[0]) {
      for (const r of searchDocs(process.cwd(), rest[0], { dbPath: flag('db'), limit: Number(flag('limit')) || 5 })) {
        console.log(`${r.score}\t${r.path}\t${r.heading}${r.superseded ? '\t(superseded)' : ''}`);
      }
    } else {
      console.error('usage: doc-index update | search "<query>" [--db <file>] [--limit N]');
      process.exit(1);
    }
  } catch (err) {
    console.error(`doc-index failed: ${err.message}`);
    process.exit(1);
  }
}
