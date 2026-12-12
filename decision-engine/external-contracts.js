// External-contract gate — a design that calls a system it does not own (a venue
// API, a vendor feed, a webhook, an SDK) must show, per call, that the contract
// was CHECKED against the real thing, not assumed. Premia's bug history is the
// reason: a candle endpoint that costs 5x an ordinary call, a closed-time field
// read from the wrong key, a vendor column that turned null — each was a
// design-time assumption nobody probed.
//
// The design's "External contracts" section carries one table row per call:
//   Call | Auth | Rate limit / cost | Pagination | Nullable / optional fields | Errors | Verified
// A row is VERIFIED when its Verified cell names a date and the evidence behind
// it (a live probe, a recorded sample, the vendor doc + a probe, a fixture). A row
// that only links a spike (AISDLC-NNNN, docs/spikes/…) is PROVISIONAL: allowed,
// reported as advisory, never silently treated as confirmed. A row that says
// "assumed" / "unverified" / "TBD" with no spike blocks the design.

const { parseTables, columnIndex } = require('./md-tables');

const REQUIRED_COLUMNS = [
  { key: 'call', re: /\b(call|endpoint|operation|api)\b/i, label: 'Call' },
  { key: 'rate', re: /\brate\b|\bcost\b|\bquota\b|\blimit/i, label: 'Rate limit / cost' },
  { key: 'nullable', re: /\bnull|\boptional\b|\babsent\b|\bmissing\b/i, label: 'Nullable / optional fields' },
  { key: 'errors', re: /\berror/i, label: 'Errors' },
  { key: 'verified', re: /\bverif|\bevidence\b/i, label: 'Verified' },
];

const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/;
const EVIDENCE_RE = /\b(probe[sd]?|curl|sample[sd]?|recorded|response|fixture|replay|live|captured|http\s*\d{3}|headers?)\b/i;
const SPIKE_RE = /\b[A-Z][A-Z0-9]*-\d+\b|docs\/spikes\/[\w./-]+|\bspike\b/;
const UNVERIFIED_RE = /\b(unverified|assumed|assumption|tbd|unknown|not (yet )?(checked|verified|probed)|to be confirmed|todo)\b/i;
const EMPTY_CELL_RE = /^(?:[-–—?]|n\/?a|none|tbd|)$/i;

// What counts as a design that integrates something it does not own. The frontmatter
// is authoritative: `externalContracts: none` opts out, `externalContracts: required`
// (or a label such as integration/api/external/webhook) opts in; otherwise the text decides.
const LABEL_TRIGGERS = new Set(['integration', 'api', 'external', 'webhook']);
const TEXT_TRIGGER_RE = /\b(third[- ]party|external (?:api|service|venue|contract|system|feed)|venue apis?|vendor apis?|webhooks?|upstream apis?|exchange apis?)\b/i;

function labelsOf(frontmatter) {
  const raw = frontmatter.labels;
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,\s]+/) : []);
  return list.map((l) => String(l).toLowerCase());
}

function externalContractsRequired(frontmatter, text) {
  const declared = String(frontmatter.externalContracts || '').toLowerCase();
  if (declared === 'none') return false;
  if (declared === 'required') return true;
  if (labelsOf(frontmatter).some((l) => LABEL_TRIGGERS.has(l))) return true;
  return TEXT_TRIGGER_RE.test(String(text || ''));
}

function contractTable(content) {
  return parseTables(content).find((t) => REQUIRED_COLUMNS.every((c) => columnIndex(t, c.re) !== -1)) || null;
}

// Classify a Verified cell: 'verified' | 'provisional' | 'unverified'.
function classifyEvidence(cell) {
  const text = String(cell || '');
  if (DATE_RE.test(text) && EVIDENCE_RE.test(text) && !UNVERIFIED_RE.test(text)) return 'verified';
  if (SPIKE_RE.test(text)) return 'provisional';
  return 'unverified';
}

// Issues for the "External contracts" section content. Returns { issues, advisory }.
function externalContractIssues(content) {
  const section = 'External contracts';
  const table = contractTable(content);
  if (!table) {
    return {
      issues: [{ code: 'external-contracts-no-table', section, message: `External contracts has no contract table — one row per external call with columns ${REQUIRED_COLUMNS.map((c) => c.label).join(' | ')} (plus Auth and Pagination)` }],
      advisory: [],
    };
  }
  if (!table.cells.length) {
    return { issues: [{ code: 'external-contracts-empty', section, message: 'External contracts table has no rows — list every external call the design makes' }], advisory: [] };
  }
  const idx = Object.fromEntries(REQUIRED_COLUMNS.map((c) => [c.key, columnIndex(table, c.re)]));
  const issues = [];
  const advisory = [];
  for (const row of table.cells) {
    const call = row[idx.call] || '(unnamed call)';
    const blank = ['rate', 'nullable', 'errors'].filter((k) => EMPTY_CELL_RE.test(row[idx[k]] || ''));
    if (blank.length) {
      issues.push({ code: 'external-contract-incomplete', section, message: `"${call}": ${blank.map((k) => REQUIRED_COLUMNS.find((c) => c.key === k).label).join(', ')} not stated — read it from the vendor docs and a live response, do not leave it blank` });
    }
    const state = classifyEvidence(row[idx.verified]);
    if (state === 'unverified') {
      issues.push({ code: 'external-contract-unverified', section, message: `"${call}" is not verified — probe the real endpoint and record the date and evidence (e.g. "2026-12-04 curl probe, headers + 3 responses"), or link the spike that will` });
    } else if (state === 'provisional') {
      advisory.push({ code: 'external-contract-provisional', message: `"${call}" rests on a spike, not a probe — the design is provisional until it reports` });
    }
  }
  return { issues, advisory };
}

module.exports = { externalContractsRequired, externalContractIssues, classifyEvidence, contractTable, REQUIRED_COLUMNS };
