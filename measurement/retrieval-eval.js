// Retrieval eval — does the documentation search put the right docs in front of an
// agent? Ground truth is the repo's own history: what a task, a design or a bug
// report actually cites. The query is the item's text with every citation REMOVED
// (paths, DEC ids), the expected set is what was removed, so a system cannot win by
// matching the citation itself.
//
//   cases   tasks   title + body        -> docs/*.md and ADRs they reference
//           bugs    summary + actual    -> relatedPrd, relatedAdrs, cited docs
//           designs context             -> spikes/guides/validation/ADRs they cite
//   systems baseline  what ships today: reference-docs name/topic matching
//           fts       doc-index: section-level BM25 + identifier weighting
//   metrics hit@5 (any expected doc in the top 5), recall@5 (capped at the expected
//           size), precision@3, MRR@10
//   scopes  md   markdown docs only (fair to the baseline, which cannot return ADRs)
//           all  markdown docs and ADRs
//
//   node measurement/retrieval-eval.js <repo-root> [--db <file>] [--json <file>] [--max-cases N]
//
// Read-only on the repo: the index is written to a temp file, never into the repo.

const { existsSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const yaml = require('js-yaml');
const { updateIndex, searchDocs, parseFrontmatter } = require('../decision-engine/doc-index');
const { indexReferenceDocs, selectReferenceDocs } = require('../decision-engine/reference-docs');

const DOC_PATH_RE = /\bdocs\/[\w./-]+?\.md\b/g;
const DEC_RE = /\bDEC-\d{4}\b/g;
const TASK_ID_RE = /\bAISDLC-\d+\b/g;
const MAX_QUERY_CHARS = 3000;
const K_RECALL = 5;
const K_PRECISION = 3;
const K_MRR = 10;

const decPath = (id) => `.ai-sdlc/_decisions/${id}.yaml`;

function sectionOf(body, names) {
  const re = new RegExp(`^##\\s+(?:${names.join('|')})[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, 'im');
  const m = body.match(re);
  return m ? m[1].trim() : '';
}

// Remove every citation from the text; return { query, cited } with `cited` the set of existing doc paths removed.
function stripCitations(root, text) {
  const cited = new Set();
  const query = String(text || '')
    .replace(DOC_PATH_RE, (p) => { if (existsSync(join(root, p))) cited.add(p); return ' '; })
    .replace(DEC_RE, (id) => { if (existsSync(join(root, decPath(id)))) cited.add(decPath(id)); return ' '; })
    .replace(TASK_ID_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_CHARS);
  return { query, cited };
}

function readDocsIn(root, dir) {
  const full = join(root, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full).filter((f) => f.endsWith('.md') && !f.startsWith('_')).sort().map((f) => ({ rel: `${dir}/${f}`, text: readFileSync(join(full, f), 'utf8') }));
}

function titleOf(frontmatter, body) {
  return String(frontmatter.title || (body.match(/^#\s+(.+)$/m) || [])[1] || '');
}

function taskCases(root) {
  const cases = [];
  for (const dir of ['backlog/tasks', 'backlog/completed']) {
    for (const { rel, text } of readDocsIn(root, dir)) {
      const { frontmatter, body } = parseFrontmatter(text);
      const own = String(frontmatter.id || '');
      const refs = [...(Array.isArray(frontmatter.references) ? frontmatter.references : []), (frontmatter.specRef || {}).artifactPath].filter(Boolean).join('\n');
      const { query, cited } = stripCitations(root, `${titleOf(frontmatter, body)}\n${body}\n${refs}`);
      // The task's own plan is an output of the task, not knowledge it consulted.
      const expected = new Set([...cited].filter((p) => !own || !p.includes(own)));
      // The title/body without the reference lines is the query; the refs only supplied ground truth.
      const textOnly = stripCitations(root, `${titleOf(frontmatter, body)}\n${body}`).query;
      if (expected.size) cases.push({ type: 'task', id: rel, query: textOnly || query, expected });
    }
  }
  return cases;
}

function bugCases(root) {
  const cases = [];
  for (const { rel, text } of readDocsIn(root, 'docs/bugs')) {
    const { frontmatter, body } = parseFrontmatter(text);
    const adrs = (Array.isArray(frontmatter.relatedAdrs) ? frontmatter.relatedAdrs : []).map(String).filter((id) => existsSync(join(root, decPath(id)))).map(decPath);
    const prd = typeof frontmatter.relatedPrd === 'string' && existsSync(join(root, frontmatter.relatedPrd)) ? [frontmatter.relatedPrd] : [];
    const queryText = `${sectionOf(body, ['Summary'])}\n${sectionOf(body, ['Actual behavior', 'Actual'])}`;
    const { query, cited: inText } = stripCitations(root, queryText);
    const { cited: inBody } = stripCitations(root, body);
    const expected = new Set([...prd, ...adrs, ...inBody, ...inText]);
    expected.delete(rel);
    if (expected.size && query.length > 40) cases.push({ type: 'bug', id: rel, query, expected });
  }
  return cases;
}

function designCases(root) {
  const cases = [];
  for (const { rel, text } of readDocsIn(root, 'docs/design')) {
    const { frontmatter, body } = parseFrontmatter(text);
    const context = sectionOf(body, ['Context', 'Overview', 'Background', '1\\.']) || body.slice(0, MAX_QUERY_CHARS);
    const { query } = stripCitations(root, context);
    const { cited } = stripCitations(root, `${body}\n${yaml.dump(frontmatter.relatedAdrs || [])}`);
    const expected = new Set([...cited].filter((p) => p !== rel && !p.startsWith('docs/design/') && !p.startsWith('docs/plans/') && !p.startsWith('docs/prd/')));
    if (expected.size && query.length > 80) cases.push({ type: 'design', id: rel, query, expected });
  }
  return cases;
}

function loadCases(root) {
  return [...taskCases(root), ...bugCases(root), ...designCases(root)];
}

// ----------------------------------------------------------------- systems

function makeSystems(root, dbPath) {
  const refIndex = indexReferenceDocs(root, { dirs: ['docs'] });
  return {
    baseline: (query) => selectReferenceDocs(refIndex, query, { maxDocs: K_MRR }).map((d) => d.path),
    fts: (query, scope) => searchDocs(root, query, { dbPath, limit: K_MRR, excludeKinds: scope === 'md' ? ['adr'] : undefined }).map((d) => d.path),
  };
}

// ----------------------------------------------------------------- metrics

function score(ranked, expected) {
  const top = (k) => ranked.slice(0, k);
  const hits5 = top(K_RECALL).filter((p) => expected.has(p)).length;
  const hits3 = top(K_PRECISION).filter((p) => expected.has(p)).length;
  const first = ranked.slice(0, K_MRR).findIndex((p) => expected.has(p));
  return {
    hit: hits5 > 0 ? 1 : 0,
    recall: hits5 / Math.min(expected.size, K_RECALL),
    precision: hits3 / K_PRECISION,
    mrr: first === -1 ? 0 : 1 / (first + 1),
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function run(root, { dbPath, maxCases } = {}) {
  const cases = loadCases(root).slice(0, maxCases || Infinity);
  const systems = makeSystems(root, dbPath);
  const results = [];
  const latency = { fts: [] };
  for (const scope of ['md', 'all']) {
    const scoped = cases
      .map((c) => ({ ...c, expected: new Set([...c.expected].filter((p) => scope === 'all' || p.endsWith('.md'))) }))
      .filter((c) => c.expected.size);
    for (const [name, fn] of Object.entries(systems)) {
      const perType = {};
      for (const c of scoped) {
        const t0 = process.hrtime.bigint();
        let ranked = fn(c.query, scope);
        if (name === 'fts') latency.fts.push(Number(process.hrtime.bigint() - t0) / 1e6);
        if (scope === 'md') ranked = ranked.filter((p) => p.endsWith('.md'));
        ranked = ranked.slice(0, K_MRR);
        (perType[c.type] = perType[c.type] || []).push(score(ranked, c.expected));
        (perType.all = perType.all || []).push(score(ranked, c.expected));
      }
      for (const [type, scores] of Object.entries(perType)) {
        results.push({ scope, system: name, type, n: scores.length, hit5: mean(scores.map((s) => s.hit)), recall5: mean(scores.map((s) => s.recall)), precision3: mean(scores.map((s) => s.precision)), mrr: mean(scores.map((s) => s.mrr)) });
      }
    }
  }
  const sorted = [...latency.fts].sort((a, b) => a - b);
  return { cases: cases.length, results, latencyMs: { mean: mean(sorted), p95: sorted[Math.floor(sorted.length * 0.95)] || 0 } };
}

function format({ cases, results, latencyMs }) {
  const pct = (x) => `${(x * 100).toFixed(0)}%`.padStart(5);
  const lines = [`cases: ${cases}   fts query latency: mean ${latencyMs.mean.toFixed(1)} ms, p95 ${latencyMs.p95.toFixed(1)} ms`];
  for (const scope of ['md', 'all']) {
    lines.push('', `scope: ${scope}${scope === 'md' ? ' (markdown only)' : ' (markdown + ADRs)'}`, 'type    system     n    hit@5  recall@5  prec@3   MRR');
    for (const type of ['all', 'task', 'bug', 'design']) {
      for (const system of ['baseline', 'fts']) {
        const r = results.find((x) => x.scope === scope && x.type === type && x.system === system);
        if (r) lines.push(`${type.padEnd(7)} ${system.padEnd(9)} ${String(r.n).padStart(4)}  ${pct(r.hit5)}  ${pct(r.recall5)}    ${pct(r.precision3)}  ${r.mrr.toFixed(2)}`);
      }
    }
  }
  return lines.join('\n');
}

module.exports = { loadCases, stripCitations, score, run, format };

if (require.main === module) {
  const args = process.argv.slice(2);
  const flag = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--db' && args[args.indexOf(a) - 1] !== '--json' && args[args.indexOf(a) - 1] !== '--max-cases') || process.cwd());
  const ownDir = flag('db') ? null : mkdtempSync(join(tmpdir(), 'retrieval-eval-'));
  const dbPath = flag('db') || join(ownDir, 'docs.sqlite');
  try {
    const stats = updateIndex(root, { dbPath });
    console.log(`indexed ${stats.docs} docs, ${stats.sections} sections in ${stats.ms} ms`);
    const out = run(root, { dbPath, maxCases: Number(flag('max-cases')) || undefined });
    console.log(format(out));
    if (flag('json')) writeFileSync(flag('json'), JSON.stringify(out, null, 2));
  } catch (err) {
    console.error(`retrieval-eval failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    if (ownDir) rmSync(ownDir, { recursive: true, force: true });
  }
}
