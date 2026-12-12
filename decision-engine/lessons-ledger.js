// Lessons ledger — what each confirmed bug taught, carried into the next design,
// plan and implementation. A bug report's "Process miss" section says which part of
// the process let it through (class), why, and the one rule that would have stopped it
// (lesson). This module collects those lessons and puts the relevant ones in front of
// the agents working on something similar, so a rule the repo paid for is applied, not
// rediscovered — premia's venue-time-and-status defect came back four times.
//
//   formatLessonsContext   the few lessons relevant to a task, appended to the spec block
//   lessonsLookup          list / search them (MCP lessons_lookup)
//   summary                lessons per class — what the process keeps missing
//
// Matching favours precision: a lesson names `Applies to:` terms (venues, components,
// topics), or shares >= 3 distinctive terms with the task text.

const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join, resolve, relative } = require('node:path');
const { parsePrd } = require('./prd-gate');
const { resolveInside } = require('./design-gate');

const DEFAULT_DIRS = [join('docs', 'bugs')];
const CLASSES = ['assumption-unverified', 'precedent-ignored', 'requirement-gap', 'test-gap', 'environment', 'regression', 'other'];
const MIN_TERM_HITS = 3;
const MAX_LESSONS = 5;
const FIELD = (name) => new RegExp(`^\\W*(?:\\*\\*)?${name}(?:\\*\\*)?\\s*:\\s*(.+)$`, 'im');

function termsOf(text) {
  const { terms } = require('./decisions');
  return terms(String(text || '').replace(/[-_/.]+/g, ' '));
}

const fieldOf = (content, name) => ((content.match(FIELD(name)) || [])[1] || '').trim();

// The Process miss of one bug report: { class, why, lesson, appliesTo[] } or null.
function parseProcessMiss(markdown) {
  const { sections } = parsePrd(markdown);
  const sec = sections.find((s) => /^process miss/i.test(s.heading));
  if (!sec || !sec.hasContent) return null;
  const cls = fieldOf(sec.content, 'class').toLowerCase().replace(/[`*]/g, '');
  const lesson = fieldOf(sec.content, 'lesson');
  if (!lesson) return null;
  return {
    class: cls,
    why: fieldOf(sec.content, 'why the process missed it'),
    lesson,
    appliesTo: fieldOf(sec.content, 'applies to').split(/[,;]/).map((t) => t.trim().toLowerCase()).filter(Boolean),
  };
}

// Lessons of every confirmed bug report under the dirs.
function loadLessons(root, { dirs = DEFAULT_DIRS } = {}) {
  const out = [];
  for (const d of dirs) {
    const dir = resolveInside(root, d);
    if (!dir || !existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith('.md') || f.startsWith('_')) continue;
      try {
        const full = join(dir, f);
        const md = readFileSync(full, 'utf8');
        const { frontmatter } = parsePrd(md);
        if (String(frontmatter.status || '').toLowerCase() !== 'confirmed') continue;
        const miss = parseProcessMiss(md);
        if (!miss) continue;
        const title = ((md.match(/^#\s+(?:Bug:\s*)?(.+)$/m) || [])[1] || f).trim();
        out.push({
          ...miss,
          bugId: String(frontmatter.bugId || f.replace(/\.md$/, '')),
          title,
          path: relative(resolve(root), full),
          terms: termsOf(`${title} ${miss.lesson}`),
          tags: new Set(miss.appliesTo.flatMap((t) => [...termsOf(t)])),
        });
      } catch {
        /* an unreadable bug report contributes no lesson */
      }
    }
  }
  return out;
}

// The lessons most relevant to the text, best first.
function selectLessons(lessons, queryText, { max = MAX_LESSONS, loose = false } = {}) {
  const query = termsOf(queryText);
  return lessons
    .map((l) => {
      const tagHits = [...l.tags].filter((t) => query.has(t)).length;
      const termHits = [...l.terms].filter((t) => query.has(t)).length;
      const ok = tagHits > 0 || termHits >= (loose ? 1 : MIN_TERM_HITS);
      return { l, score: ok ? tagHits * 5 + termHits : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.l.bugId.localeCompare(b.l.bugId))
    .slice(0, max)
    .map((x) => x.l);
}

const line = (l) => `- [${l.class || 'other'}] ${l.lesson} (${l.path})`;

// The prompt block for a task, or null when no lesson applies.
function formatLessonsContext(root, texts, opts = {}) {
  const lessons = selectLessons(loadLessons(root, opts), (texts || []).filter(Boolean).join('\n'), opts);
  if (!lessons.length) return null;
  return [
    'LESSONS FROM PAST BUGS — rules this repo already paid for. Each came from a confirmed bug; apply it, do not rediscover it.',
    ...lessons.map(line),
    '- If your approach conflicts with one of these, say so and why; `lessons_lookup` lists them all.',
  ].join('\n');
}

// Pull side: no args lists every lesson; `query` searches them.
function lessonsLookup(root, { query } = {}, opts = {}) {
  const all = loadLessons(root, opts);
  if (!all.length) return 'No lessons yet — bug reports with a "Process miss" section (bugStyle: v2) feed this ledger.';
  if (!query) return ['Lessons:', ...all.map(line)].join('\n');
  const hits = selectLessons(all, query, { ...opts, max: 10, loose: true });
  return hits.length ? ['Lessons matching your query:', ...hits.map(line)].join('\n') : `No lesson matches "${query}". There are ${all.length}; list them with no query.`;
}

// Lessons per class — which part of the process keeps letting bugs through.
function summary(root, opts = {}) {
  const counts = {};
  for (const l of loadLessons(root, opts)) counts[l.class || 'other'] = (counts[l.class || 'other'] || 0) + 1;
  return counts;
}

module.exports = { loadLessons, selectLessons, formatLessonsContext, lessonsLookup, parseProcessMiss, summary, CLASSES, DEFAULT_DIRS };

// CLI: node decision-engine/lessons-ledger.js [--summary]
if (require.main === module) {
  const root = process.cwd();
  console.log(process.argv.includes('--summary') ? JSON.stringify(summary(root), null, 2) : lessonsLookup(root, {}));
}
