// Prior-art gate — a design shows it studied how similar problems are already solved
// BEFORE it chose its own way: by others (a library, a platform, a paper, a venue's own
// reference client) and by us (a sibling implementation already in this repo). Premia's
// history is the reason: the NautilusTrader comparison that found five order-path bugs
// ran 15 days after the order-execution design shipped, and several defects were a
// sibling venue already done right ("Kalshi is correct") that a new venue did not copy.
//
// The design's "Prior art" section carries one table row per precedent:
//   Precedent | Kind | What it does | We take | We reject (and why) | Evidence
// Kind is internal (a path in this repo) or external (a URL or a recorded doc). Each row
// must say what we take AND what we reject and why — a list of links is not research.
// A design needs >= 2 external and >= 1 internal precedent, or an explicit
// "No internal/external precedent: searched …" line naming what was searched.
// `priorArt: none` in the frontmatter opts a design out (a refactor with no new approach).

const { parseTables, columnIndex } = require('./md-tables');
const { PLACEHOLDER_RE } = require('./interview-gate');

const COLUMNS = [
  { key: 'precedent', re: /^precedent/i, label: 'Precedent' },
  { key: 'kind', re: /^kind/i, label: 'Kind' },
  { key: 'take', re: /\bwe take\b/i, label: 'We take' },
  { key: 'reject', re: /\breject/i, label: 'We reject (and why)' },
  { key: 'evidence', re: /\bevidence\b/i, label: 'Evidence' },
];

const MIN_EXTERNAL = 2;
const MIN_INTERNAL = 1;
const MIN_JUDGEMENT_CHARS = 15;
const URL_RE = /https?:\/\/[^\s)|]+/i;
const DOC_PATH_RE = /\bdocs\/[\w./-]+/i;
const REPO_PATH_RE = /(?:^|[\s`(])((?:[\w.-]+\/)+[\w.-]+|[\w.-]+\.(?:go|rs|py|ts|tsx|js|sql|yaml|yml|md))(?::\d+(?:-\d+)?)?(?=[\s`),;|]|$)/;
const WAIVER_RE = /^\W*(?:\*\*)?no (internal|external) precedent(?:\*\*)?\s*:\s*(.{20,})$/gim;

function priorArtOptedOut(frontmatter) {
  return String(frontmatter.priorArt || '').toLowerCase() === 'none';
}

function waivers(content) {
  return new Set([...String(content || '').matchAll(WAIVER_RE)].map((m) => m[1].toLowerCase()));
}

function repoPathOf(cell) {
  const m = String(cell || '').replace(/[`*]/g, ' ').match(REPO_PATH_RE);
  return m ? m[1] : null;
}

// Issues for the "Prior art" section content.
//   pathExists(rel)  repo-relative existence check; omitted = paths are not verified
function priorArtIssues(content, { pathExists } = {}) {
  const section = 'Prior art';
  const table = parseTables(content).find((t) => COLUMNS.every((c) => columnIndex(t, c.re) !== -1));
  if (!table) {
    return [{ code: 'prior-art-no-table', section, message: `Prior art has no precedent table — columns ${COLUMNS.map((c) => c.label).join(' | ')}; one row per solution studied (others' and our own sibling implementations)` }];
  }
  const idx = Object.fromEntries(COLUMNS.map((c) => [c.key, columnIndex(table, c.re)]));
  const issues = [];
  let external = 0;
  let internal = 0;
  for (const row of table.cells) {
    const name = row[idx.precedent] || '(unnamed)';
    const kind = (row[idx.kind] || '').toLowerCase();
    if (!/^(internal|external)\b/.test(kind)) {
      issues.push({ code: 'prior-art-bad-kind', section, message: `"${name}": Kind must be internal (in this repo) or external` });
      continue;
    }
    const isInternal = kind.startsWith('internal');
    if (isInternal) internal++; else external++;
    for (const k of ['take', 'reject']) {
      const cell = row[idx[k]] || '';
      if (cell.length < MIN_JUDGEMENT_CHARS || PLACEHOLDER_RE.test(cell)) {
        issues.push({ code: 'prior-art-no-judgement', section, message: `"${name}": "${COLUMNS.find((c) => c.key === k).label}" is empty — say what we adopt and what we reject and why; a link is not research` });
      }
    }
    const evidence = row[idx.evidence] || '';
    if (isInternal) {
      const rel = repoPathOf(evidence);
      if (!rel) issues.push({ code: 'prior-art-internal-no-path', section, message: `"${name}": an internal precedent needs the repo path of the code it points at in Evidence` });
      else if (pathExists && !pathExists(rel)) issues.push({ code: 'prior-art-internal-path-missing', section, message: `"${name}": ${rel} does not exist in the repo — point at the real sibling implementation` });
    } else if (!URL_RE.test(evidence) && !DOC_PATH_RE.test(evidence)) {
      issues.push({ code: 'prior-art-external-no-source', section, message: `"${name}": an external precedent needs a URL or a recorded doc path in Evidence` });
    }
  }
  const waived = waivers(content);
  if (external < MIN_EXTERNAL && !waived.has('external')) {
    issues.push({ code: 'prior-art-too-few-external', section, message: `Prior art lists ${external} external precedent(s) (< ${MIN_EXTERNAL}) — study how others solve this, or add "No external precedent: searched <queries and sources>"` });
  }
  if (internal < MIN_INTERNAL && !waived.has('internal')) {
    issues.push({ code: 'prior-art-too-few-internal', section, message: `Prior art lists ${internal} internal precedent(s) (< ${MIN_INTERNAL}) — find the sibling implementation in this repo (another venue, service or feature), or add "No internal precedent: searched <paths and queries>"` });
  }
  return issues;
}

// The internal precedents a design names: [{ name, path }] — what the plan and the implementer must follow or answer.
function internalPrecedents(content) {
  const table = parseTables(content).find((t) => COLUMNS.every((c) => columnIndex(t, c.re) !== -1));
  if (!table) return [];
  const idx = Object.fromEntries(COLUMNS.map((c) => [c.key, columnIndex(table, c.re)]));
  return table.cells
    .filter((row) => /^internal\b/i.test(row[idx.kind] || ''))
    .map((row) => ({ name: row[idx.precedent] || '', path: repoPathOf(row[idx.evidence]) }))
    .filter((p) => p.path);
}

module.exports = { priorArtIssues, priorArtOptedOut, internalPrecedents, repoPathOf, COLUMNS, MIN_EXTERNAL, MIN_INTERNAL };
