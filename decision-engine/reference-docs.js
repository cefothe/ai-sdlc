// Reference docs — the repo's recorded EVIDENCE about the outside world: spike
// findings, live-probe reports, validation runs and field-mapping guides. They sit
// in docs/spikes, docs/guides and docs/validation, and until now no step read them,
// so a probe that settled "this endpoint costs 50 tokens" never reached the agent
// designing the next call to it.
//
// Two paths, one source:
//   push  formatReferenceContext   the few docs most related to a task, token-budgeted,
//                                  appended to the spec block (spec-context)
//   pull  referenceLookup          search / list / read one, served over MCP
//
// Relatedness favours precision — a wrong doc costs context and misleads. Three tiers:
//   cited   the task text names the doc's path             -> pushed in full
//   tagged  the doc declares `topics:` (or tags / venues / labels / covers) in its
//           frontmatter and the task text names one          -> pushed in full
//   name    the doc's file name and title share >= 3 distinctive terms with the task
//                                                           -> only listed as "possibly related"
// Only cited and tagged docs are injected: measured on a real 40-doc corpus, name matches
// were right about half the time (premia-style titles are whole sentences, and a few huge
// guides mention every venue), and a wrong 9k-char block misleads more than it helps. Section
// headings and body prose are never matched. `reference_lookup` is the pull path for the rest;
// tagging a doc with `topics:` is how a project makes it reach the right tasks.

const { existsSync, readFileSync, readdirSync, statSync } = require('node:fs');
const { join, relative, resolve, sep } = require('node:path');
const { parsePrd } = require('./prd-gate');
const { loadDoc, allocate, renderDoc } = require('./doc-budget');
const { resolveInside } = require('./design-gate');

const DEFAULTS = {
  dirs: [join('docs', 'spikes'), join('docs', 'guides'), join('docs', 'validation')],
  maxDocs: 3,
  maxChars: 9000,
};
const MAX_DEPTH = 3;
const MAX_FILE_BYTES = 400000;
const OPENING_CHARS = 900;
const MAX_READ_CHARS = 16000;

// What the evidence says first: the outcome, then the contract it settled.
const REFERENCE_PRIORITY = [
  'Result', 'Verified', 'Findings', 'Conclusion', 'Contract', 'Decision', 'Summary', 'Question',
];

const headingMatches = (heading, name) => String(heading || '').toLowerCase().includes(name.toLowerCase());

function settings(opts = {}) {
  return { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined && v !== null)) };
}

// Markdown files under the dirs (recursive, bounded), repo-relative, sorted.
function listReferenceFiles(root, dirs = DEFAULTS.dirs) {
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH && !/^[._]/.test(e.name)) walk(full, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name) && !e.name.startsWith('_')) out.push(relative(resolve(root), full));
    }
  };
  for (const d of dirs) {
    const full = resolveInside(root, d);
    if (full && existsSync(full)) walk(full, 0);
  }
  return out.sort();
}

function termsOf(text) {
  const { terms } = require('./decisions');
  return terms(String(text || '').replace(/[-_/.]+/g, ' '));
}

// { path, title, sections, strong, tags } for each reference doc; an unreadable or oversized file is left out.
// strong = terms of the file name and title; tags = frontmatter topics/tags/venues/labels/covers.
function indexReferenceDocs(root, opts = {}) {
  const { dirs } = settings(opts);
  const index = [];
  for (const path of listReferenceFiles(root, dirs)) {
    try {
      const full = resolve(root, path);
      if (statSync(full).size > MAX_FILE_BYTES) continue;
      const md = readFileSync(full, 'utf8');
      const { frontmatter, sections } = parsePrd(md);
      const title = ((md.match(/^#\s+(.+)$/m) || [])[1] || path.replace(/^.*[\\/]/, '').replace(/\.md$/i, '')).trim();
      const tagged = ['topics', 'tags', 'venues', 'labels', 'covers'].flatMap((k) => (Array.isArray(frontmatter[k]) ? frontmatter[k] : []));
      index.push({
        path,
        title,
        sections: sections.map((s) => s.heading),
        strong: termsOf(`${path.replace(/^.*[\\/]/, '')} ${title}`),
        tags: new Set(tagged.flatMap((t) => [...termsOf(t)])),
      });
    } catch {
      /* an unreadable doc is left out of the index */
    }
  }
  return index;
}

// With a handful of docs, document frequency says nothing about distinctiveness.
const MIN_CORPUS_FOR_DF = 8;
const COMMON_SHARE = 0.25;
const TAG_WEIGHT = 6;
const EXPLICIT_WEIGHT = 100;
const MIN_NAME_HITS = 3;
const MIN_NAME_SCORE = 4;

function scoreDoc(doc, { query, text, df, total, loose }) {
  const lowerText = text.toLowerCase();
  const base = doc.path.replace(/^.*[\\/]/, '').toLowerCase();
  if (lowerText.includes(doc.path.toLowerCase()) || (base.length > 8 && lowerText.includes(base))) return { score: EXPLICIT_WEIGHT, tier: 'cited' };
  let score = 0;
  let tagged = false;
  for (const t of doc.tags) if (query.has(t)) { score += TAG_WEIGHT; tagged = true; }
  let nameHits = 0;
  for (const t of doc.strong) {
    if (!query.has(t)) continue;
    if (total >= MIN_CORPUS_FOR_DF && df.get(t) > COMMON_SHARE * total) continue;
    nameHits++;
    score += Math.log(1 + total / df.get(t));
  }
  // A name match needs three distinctive terms (or a tag): premia-style titles are whole
  // sentences, so one or two shared words ("venue", "live") are a coincidence — except in an
  // explicit search (`loose`), where the operator typed the word on purpose.
  const enough = nameHits >= (loose ? 1 : MIN_NAME_HITS) || tagged;
  return { score: enough ? score : 0, tier: tagged ? 'tagged' : 'name' };
}

// The docs the task text cites or shares distinctive name/topic terms with, best first.
function selectReferenceDocs(index, queryText, opts = {}) {
  const { maxDocs, minScore } = { ...settings(opts), minScore: opts.minScore === undefined ? MIN_NAME_SCORE : opts.minScore };
  const loose = !!opts.loose;
  const query = termsOf(queryText);
  const df = new Map();
  for (const d of index) for (const t of d.strong) df.set(t, (df.get(t) || 0) + 1);
  return index
    .map((d) => ({ d, ...scoreDoc(d, { query, text: String(queryText || ''), df, total: index.length, loose }) }))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score || a.d.path.localeCompare(b.d.path))
    .slice(0, maxDocs)
    .map((x) => ({ ...x.d, tier: x.tier }));
}

// The prompt block for a task, or null when nothing in the repo relates to it. Cited and
// tagged docs are rendered in full (budgeted); name-only matches are one "possibly related" line.
function formatReferenceContext(root, texts, opts = {}) {
  const { maxChars, maxDocs } = settings(opts);
  const selected = selectReferenceDocs(indexReferenceDocs(root, opts), (texts || []).filter(Boolean).join('\n'), { ...opts, maxDocs: maxDocs + 3 });
  const pushed = selected.filter((d) => d.tier !== 'name').slice(0, maxDocs);
  const suggested = selected.filter((d) => d.tier === 'name').slice(0, 3);
  if (!pushed.length && !suggested.length) return null;
  const lines = [];
  if (pushed.length) {
    const docs = pushed.map((d) => ({ key: d.path, doc: loadDoc(resolve(root, d.path), root, REFERENCE_PRIORITY, headingMatches) }));
    const { admitted, dropped } = allocate(docs, maxChars);
    lines.push(
      'VERIFIED REFERENCE — probes, spike findings and guides recorded in this repo about the systems this task touches.',
      '- Each reports what the real system did on its dated run. Where one disagrees with an assumption or a spec line, the recorded evidence wins: flag the contradiction, do not code around it.',
      '- Re-probe before relying on a figure that is old; `reference_lookup` lists and reads every reference doc.',
      ...docs.flatMap((d) => ['', renderDoc('Reference', d.doc, admitted.get(d.key), dropped.get(d.key))]),
    );
  }
  if (suggested.length) {
    if (lines.length) lines.push('');
    lines.push(`POSSIBLY RELATED REFERENCE (matched by name only, not checked for relevance — read with \`reference_lookup\` if it applies): ${suggested.map((d) => d.path).join(', ')}`);
  }
  return lines.join('\n');
}

function isInsideDirs(root, rel, dirs) {
  const full = resolveInside(root, rel);
  if (!full) return null;
  return dirs.some((d) => {
    const base = resolveInside(root, d);
    return base && full.startsWith(base + sep);
  }) ? full : null;
}

// Pull side: no args lists the docs; `query` searches them; `path` reads one in full.
// Plain text, never throws on a missing doc.
function referenceLookup(root, { query, path } = {}, opts = {}) {
  const { dirs } = settings(opts);
  if (path) {
    const full = isInsideDirs(root, String(path), dirs);
    if (!full || !/\.md$/i.test(full)) return `${path} is not a reference doc — they live under ${dirs.join(', ')}.`;
    if (!existsSync(full)) return `No reference doc at ${path}.`;
    const text = readFileSync(full, 'utf8');
    return text.length > MAX_READ_CHARS ? `${text.slice(0, MAX_READ_CHARS)}\n…[truncated — open ${path}]` : text;
  }
  const index = indexReferenceDocs(root, opts);
  if (!index.length) return `No reference docs under ${dirs.join(', ')}.`;
  if (!query) return ['Reference docs:', ...index.map((d) => `- ${d.path} — ${d.title}`)].join('\n');
  const hits = selectReferenceDocs(index, query, { ...opts, maxDocs: 8, minScore: 1, loose: true });
  return hits.length
    ? ['Reference docs matching your query:', ...hits.map((d) => `- ${d.path} — ${d.title} (sections: ${d.sections.slice(0, 6).join(', ')})`)].join('\n')
    : `No reference doc matches "${query}". All: ${index.map((d) => d.path).join(', ')}`;
}

module.exports = { formatReferenceContext, referenceLookup, indexReferenceDocs, selectReferenceDocs, listReferenceFiles, DEFAULTS };
