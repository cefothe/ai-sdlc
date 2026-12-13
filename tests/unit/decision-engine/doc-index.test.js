const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { updateIndex, searchDocs, readDoc, listDocFiles, chunkMarkdown, chunkDecision, identifiersOf, ftsQuery } = require(path.join(ROOT, 'decision-engine', 'doc-index.js'));

const KALSHI_BUG = `---
status: confirmed
---

# Bug: every Kalshi candle request costs 50 venue tokens

## Summary
The limiter counts one request but the venue charges the x-ratelimit-cost header, 50 tokens for a candlesticks call.

## Actual behavior
79 of 114 requests answered 429 during the burst on the /candlesticks route.
`;
const POLY_GUIDE = `# Polymarket time columns

## closed_time
closedTime is when a closed Polymarket market closed; endDate is only the scheduled end of the market.

## Other
Unrelated paragraph about order books and depth snapshots for every venue we mirror.
`;
const OLD_DESIGN = `---
status: superseded
supersededBy: docs/design/new.md
---

# Old candle design

## Rate limits
The candle limiter counts one request per call and ignores the venue token cost for candlesticks.
`;
const ADR = `apiVersion: ai-sdlc.io/v1alpha1
kind: Decision
metadata:
  id: DEC-0440
spec:
  summary: The 429 breaker pauses a venue after repeated rate-limit answers.
  options:
    - id: breaker
      description: Chosen, pause the venue on repeated 429 so the budget recovers without a retry storm.
    - id: none
      description: Rejected, keep retrying and risk a ban from the venue.
status:
  lifecycle: accepted
`;

let root;
let db;
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'docindex-'));
  db = path.join(root, '.cache', 'docs.sqlite');
  write('docs/bugs/kalshi-candle-cost.md', KALSHI_BUG);
  write('docs/guides/polymarket-time.md', POLY_GUIDE);
  write('docs/design/old-candles.md', OLD_DESIGN);
  write('.ai-sdlc/_decisions/DEC-0440.yaml', ADR);
  write('src/ignored.md', '# not documentation\n\nThis file is outside the indexed directories entirely.\n');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('chunking', () => {
  test('sections carry their heading path; mermaid blocks and short stubs are dropped', () => {
    const c = chunkMarkdown('# T\n\n## A\n### B\nBody of the nested section, long enough to keep.\n\n```mermaid\nflowchart LR\n  a-->b\n```\n\n## Tiny\nx\n', 'f');
    expect(c.sections.map((s) => s.heading)).toEqual(['T > A > B']);
    expect(c.sections[0].text).not.toMatch(/flowchart/);
  });

  test('a long section is split into pieces under the size cap', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`).join('\n\n');
    const c = chunkMarkdown(`# T\n\n## Big\n${long}\n`, 'f');
    expect(c.sections.length).toBeGreaterThan(3);
    expect(Math.max(...c.sections.map((s) => s.text.length))).toBeLessThanOrEqual(1800);
  });

  test('frontmatter status and supersededBy are read; a code fence hides # comments', () => {
    const c = chunkMarkdown('---\nstatus: Superseded\nsupersededBy: docs/x.md\n---\n# T\n\n## Code\n```bash\n# not a heading\necho hello world this is a long enough line\n```\n', 'f');
    expect(c).toMatchObject({ status: 'superseded', supersededBy: 'docs/x.md' });
    expect(c.sections.map((s) => s.heading)).toEqual(['T > Code']);
  });

  test('an ADR becomes one doc with decision and option sections', () => {
    const c = chunkDecision(ADR, 'DEC-0440');
    expect(c.title).toMatch(/^DEC-0440: The 429 breaker/);
    expect(c.sections.map((s) => s.heading)).toEqual(['Decision', 'Options']);
  });
});

describe('identifiers', () => {
  test('snake, kebab, dotted names, paths and DEC ids normalise to lowercase alphanumerics', () => {
    expect(identifiersOf('closed_time and x-ratelimit-cost on /candlesticks, see DEC-0055 and a.b.c')).toEqual(expect.arrayContaining(['closedtime', 'xratelimitcost', 'candlesticks', 'dec0055']));
  });

  test('plain words are not identifiers', () => {
    expect(identifiersOf('the quick brown fox')).toEqual([]);
  });

  test('the FTS query ORs terms and targets identifiers in the ids column', () => {
    const q = ftsQuery('Kalshi closed_time rate');
    expect(q).toContain('"kalshi"');
    expect(q).toContain('ids:"closedtime"');
    expect(ftsQuery('the and of')).toBeNull();
  });
});

describe('updateIndex', () => {
  test('indexes docs and ADRs under the default dirs only', () => {
    expect(listDocFiles(root)).toEqual(['.ai-sdlc/_decisions/DEC-0440.yaml', 'docs/bugs/kalshi-candle-cost.md', 'docs/design/old-candles.md', 'docs/guides/polymarket-time.md']);
    const s = updateIndex(root, { dbPath: db });
    expect(s).toMatchObject({ docs: 4, added: 4, unchanged: 0, removed: 0 });
    expect(s.sections).toBeGreaterThan(4);
  });

  test('a second pass with no change re-chunks nothing', () => {
    updateIndex(root, { dbPath: db });
    expect(updateIndex(root, { dbPath: db })).toMatchObject({ added: 0, updated: 0, removed: 0, unchanged: 4 });
  });

  test('an unchanged file is skipped on size and mtime alone; touching it without a content change re-reads but does not re-chunk', () => {
    updateIndex(root, { dbPath: db });
    const f = path.join(root, 'docs/guides/polymarket-time.md');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(f, later, later);
    expect(updateIndex(root, { dbPath: db })).toMatchObject({ added: 0, updated: 0, removed: 0, unchanged: 4 });
    expect(updateIndex(root, { dbPath: db })).toMatchObject({ unchanged: 4 });
  });

  test('a doc written after the last pass is searchable on the very next call', () => {
    updateIndex(root, { dbPath: db });
    write('docs/design/fresh.md', '# Fresh design\n\n## Context\nThe zephyr_ledger_gateway reconciles balances for every portfolio overnight.\n');
    updateIndex(root, { dbPath: db });
    expect(searchDocs(root, 'zephyr_ledger_gateway reconciles balances', { dbPath: db })[0].path).toBe('docs/design/fresh.md');
  });

  test('an edited file is re-indexed, a deleted one removed, and search follows', () => {
    updateIndex(root, { dbPath: db });
    write('docs/guides/polymarket-time.md', POLY_GUIDE.replace('closedTime', 'resolvedTimestamp'));
    fs.rmSync(path.join(root, 'docs/design/old-candles.md'));
    expect(updateIndex(root, { dbPath: db })).toMatchObject({ added: 0, updated: 1, removed: 1, unchanged: 2 });
    expect(searchDocs(root, 'resolvedTimestamp market closed', { dbPath: db })[0].path).toBe('docs/guides/polymarket-time.md');
    expect(searchDocs(root, 'candle limiter ignores token cost', { dbPath: db }).map((r) => r.path)).not.toContain('docs/design/old-candles.md');
  });

  test('a corrupt doc does not abort the pass', () => {
    write('.ai-sdlc/_decisions/DEC-9999.yaml', 'metadata: [unclosed');
    expect(updateIndex(root, { dbPath: db }).skipped).toBe(1);
  });
});

describe('searchDocs', () => {
  beforeEach(() => updateIndex(root, { dbPath: db }));

  test('the right doc and section come first, with a snippet', () => {
    const [top] = searchDocs(root, 'Polymarket closed market close time versus scheduled end', { dbPath: db });
    expect(top.path).toBe('docs/guides/polymarket-time.md');
    expect(top.heading).toMatch(/closed_time/);
    expect(top.snippet).toMatch(/closedTime/);
  });

  test('an identifier in the query pulls in the doc that names it', () => {
    expect(searchDocs(root, 'what does the x-ratelimit-cost header mean for a call', { dbPath: db })[0].path).toBe('docs/bugs/kalshi-candle-cost.md');
  });

  test('a superseded doc is flagged and ranked below the live one', () => {
    const r = searchDocs(root, 'candle limiter counts one request per call ignoring venue token cost candlesticks', { dbPath: db, limit: 5 });
    const paths = r.map((x) => x.path);
    expect(paths.indexOf('docs/bugs/kalshi-candle-cost.md')).toBeLessThan(paths.indexOf('docs/design/old-candles.md'));
    expect(r.find((x) => x.path === 'docs/design/old-candles.md').superseded).toBe(true);
  });

  test('ADRs are searchable and can be filtered out', () => {
    expect(searchDocs(root, 'pause the venue after repeated 429 breaker', { dbPath: db })[0].path).toBe('.ai-sdlc/_decisions/DEC-0440.yaml');
    expect(searchDocs(root, 'pause the venue after repeated 429 breaker', { dbPath: db, excludeKinds: ['adr'] }).map((r) => r.kind)).not.toContain('adr');
  });

  test('a query of only stopwords, or an unindexed repo, returns nothing', () => {
    expect(searchDocs(root, 'the and of', { dbPath: db })).toEqual([]);
    expect(searchDocs(root, 'kalshi', { dbPath: path.join(root, 'nope', 'x.sqlite') })).toEqual([]);
  });
});

describe('readDoc', () => {
  beforeEach(() => updateIndex(root, { dbPath: db }));

  test('reads a doc, or only the sections whose heading matches', () => {
    expect(readDoc(root, { path: 'docs/guides/polymarket-time.md', dbPath: db })).toMatch(/Unrelated paragraph/);
    const only = readDoc(root, { path: 'docs/guides/polymarket-time.md', heading: 'closed_time', dbPath: db });
    expect(only).toMatch(/closedTime/);
    expect(only).not.toMatch(/Unrelated paragraph/);
  });

  test('unknown docs and headings say so', () => {
    expect(readDoc(root, { path: 'docs/none.md', dbPath: db })).toMatch(/No section/);
    expect(readDoc(root, { path: 'docs/guides/polymarket-time.md', heading: 'zzz', dbPath: db })).toMatch(/No section/);
  });
});

// A repository the size of premia_v3 (1,103 docs, ~13k sections): build, incremental update and query stay fast.
describe('premia-scale corpus', () => {
  const VENUES = ['kalshi', 'polymarket', 'cryptocom', 'defillama'];
  const TOPICS = ['candles', 'orderbook', 'settlement', 'ratelimit', 'schema', 'backfill', 'reconcile', 'basket'];
  const makeDoc = (i) => {
    const v = VENUES[i % VENUES.length];
    const t = TOPICS[i % TOPICS.length];
    const sections = Array.from({ length: 12 }, (_, s) => `## ${t} part ${s}\nThe ${v} ${t} flow number ${i} section ${s} reads the ${v}_${t}_field_${i % 50} and retries after a timeout. ${'Operators check the dashboard and the runbook for the venue. '.repeat(8)}`).join('\n\n');
    return `# ${v} ${t} note ${i}\n\n${sections}\n`;
  };
  let big;
  beforeAll(() => {
    big = fs.mkdtempSync(path.join(os.tmpdir(), 'docindex-big-'));
    fs.mkdirSync(path.join(big, 'docs', 'bulk'), { recursive: true });
    for (let i = 0; i < 1100; i++) fs.writeFileSync(path.join(big, 'docs', 'bulk', `doc-${i}.md`), makeDoc(i));
    fs.writeFileSync(path.join(big, 'docs', 'bulk', 'needle.md'), '# Needle\n\n## Finding\nThe zeta_quantum_gateway answers 418 when the lantern budget is exhausted for the venue.\n');
  });
  afterAll(() => fs.rmSync(big, { recursive: true, force: true }));

  test('builds a ~13k-section index in seconds, updates unchanged in well under a second, finds the needle fast', () => {
    const dbp = path.join(big, 'i.sqlite');
    const first = updateIndex(big, { dbPath: dbp });
    expect(first.docs).toBe(1101);
    expect(first.sections).toBeGreaterThan(13000);
    expect(first.ms).toBeLessThan(30000);

    const again = updateIndex(big, { dbPath: dbp });
    expect(again.unchanged).toBe(1101);
    expect(again.ms).toBeLessThan(3000);

    fs.appendFileSync(path.join(big, 'docs', 'bulk', 'doc-7.md'), '\n## Extra\nA brand new paragraph about the quokka_widget_protocol added later today.\n');
    expect(updateIndex(big, { dbPath: dbp })).toMatchObject({ updated: 1, added: 0, unchanged: 1100 });

    const t0 = Date.now();
    const hit = searchDocs(big, 'which answer does the zeta_quantum_gateway give when the budget runs out', { dbPath: dbp });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(hit[0].path).toBe('docs/bulk/needle.md');
    expect(searchDocs(big, 'quokka_widget_protocol', { dbPath: dbp })[0].path).toBe('docs/bulk/doc-7.md');
  }, 120000);
});
