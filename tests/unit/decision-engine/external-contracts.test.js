const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { externalContractsRequired, externalContractIssues, classifyEvidence } = require(path.join(ROOT, 'decision-engine', 'external-contracts.js'));

const HEADER = '| Call | Auth | Rate limit / cost | Pagination | Nullable / optional fields | Errors | Verified |\n|---|---|---|---|---|---|---|';
const table = (...rows) => [HEADER, ...rows].join('\n');
const row = ({ call = 'GET /markets/candlesticks', rate = '200 tokens/s, 50 per call', nullable = 'closed_time absent while open', errors = '429 no penalty', verified = '2026-12-04 curl probe, headers + 3 sample responses' } = {}) =>
  `| ${call} | API key | ${rate} | cursor | ${nullable} | ${errors} | ${verified} |`;

describe('classifyEvidence', () => {
  test.each([
    ['2026-12-04 curl probe, 3 sample responses', 'verified'],
    ['2026-11-11 live probe of the Pro API', 'verified'],
    ['AISDLC-0086 spike will settle it', 'provisional'],
    ['see docs/spikes/venue-time-columns-validation.md', 'provisional'],
    ['assumed from the vendor docs', 'unverified'],
    ['TBD', 'unverified'],
    ['', 'unverified'],
    ['2026-12-04 assumed, not probed', 'unverified'],
  ])('%s -> %s', (cell, expected) => {
    expect(classifyEvidence(cell)).toBe(expected);
  });
});

describe('externalContractsRequired', () => {
  test('externalContracts: none opts out even when the text names a venue API', () => {
    expect(externalContractsRequired({ externalContracts: 'none' }, 'calls the venue API')).toBe(false);
  });

  test('externalContracts: required opts in', () => {
    expect(externalContractsRequired({ externalContracts: 'required' }, 'plain text')).toBe(true);
  });

  test.each([['integration'], ['webhook'], ['external']])('label %s opts in', (label) => {
    expect(externalContractsRequired({ labels: [label] }, '')).toBe(true);
  });

  test('a comma-separated labels string is read', () => {
    expect(externalContractsRequired({ labels: 'db, api' }, '')).toBe(true);
  });

  test('the text decides when the frontmatter is silent', () => {
    expect(externalContractsRequired({}, 'It calls a third-party feed hourly.')).toBe(true);
    expect(externalContractsRequired({}, 'A pure in-process refactor.')).toBe(false);
  });
});

describe('externalContractIssues', () => {
  test('a fully evidenced row passes', () => {
    const r = externalContractIssues(table(row()));
    expect(r.issues).toEqual([]);
    expect(r.advisory).toEqual([]);
  });

  test('no table is blocked', () => {
    expect(externalContractIssues('GET /markets is documented upstream.').issues[0].code).toBe('external-contracts-no-table');
  });

  test('a table missing a required column is blocked as no table', () => {
    const bad = '| Call | Verified |\n|---|---|\n| GET /x | 2026-12-04 curl probe |';
    expect(externalContractIssues(bad).issues[0].code).toBe('external-contracts-no-table');
  });

  test('a table with no rows is blocked', () => {
    expect(externalContractIssues(HEADER).issues[0].code).toBe('external-contracts-empty');
  });

  test('an unverified row is blocked and names the call', () => {
    const r = externalContractIssues(table(row({ call: 'GET /pools', verified: 'assumed from the docs' })));
    expect(r.issues.map((i) => i.code)).toContain('external-contract-unverified');
    expect(r.issues[0].message).toContain('GET /pools');
  });

  test('a spike-only row is advisory, not blocking', () => {
    const r = externalContractIssues(table(row({ verified: 'AISDLC-0086 spike' })));
    expect(r.issues).toEqual([]);
    expect(r.advisory.map((a) => a.code)).toEqual(['external-contract-provisional']);
  });

  test.each([['rate'], ['nullable'], ['errors']])('a blank %s cell is blocked', (field) => {
    const r = externalContractIssues(table(row({ [field]: '-' })));
    expect(r.issues.map((i) => i.code)).toContain('external-contract-incomplete');
  });

  test('every row is checked, not only the first', () => {
    const r = externalContractIssues(table(row(), row({ call: 'GET /second', verified: 'TBD' })));
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0].message).toContain('GET /second');
  });
});
