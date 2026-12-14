const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { loadCases, stripCitations, score, run, format } = require(path.join(ROOT, 'measurement', 'retrieval-eval.js'));
const { updateIndex } = require(path.join(ROOT, 'decision-engine', 'doc-index.js'));

let root;
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'reteval-'));
  write('docs/spikes/venue-time-validation.md', '# Spike: venue time validation\n\n## Findings\nPolymarket closedTime is the close of a closed market while endDate is only the scheduled end of the market.\n');
  write('docs/guides/orderbook-depth.md', '# Orderbook depth\n\n## Depth\nSnapshots of the order book depth are kept per venue and replayed after a socket reconnect.\n');
  write('.ai-sdlc/_decisions/DEC-0055.yaml', 'metadata:\n  id: DEC-0055\nspec:\n  summary: Market identity is the venue condition id normalised once at ingest.\n  options:\n    - id: a\n      description: Chosen, one canonical identity per market for every venue.\n');
  write('backlog/tasks/AISDLC-0001 - fix-close-time.md', '---\nid: AISDLC-0001\ntitle: Polymarket closed markets show the scheduled end as the close time\nreferences:\n  - docs/spikes/venue-time-validation.md\n  - src/x.go\n---\n\n## Description\nThe close time of a closed Polymarket market is the scheduled end date, see docs/spikes/venue-time-validation.md and DEC-0055 for the contract.\n');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('stripCitations', () => {
  test('removes doc paths, DEC ids and task ids, and returns only the paths that exist', () => {
    const { query, cited } = stripCitations(root, 'See docs/spikes/venue-time-validation.md and DEC-0055, DEC-9999, docs/gone.md in AISDLC-0001.');
    expect(query).not.toMatch(/docs\/|DEC-|AISDLC/);
    expect([...cited].sort()).toEqual(['.ai-sdlc/_decisions/DEC-0055.yaml', 'docs/spikes/venue-time-validation.md']);
  });
});

describe('loadCases', () => {
  test('a task case expects what it cites and queries on text with the citations removed', () => {
    const [c] = loadCases(root);
    expect(c.type).toBe('task');
    expect([...c.expected].sort()).toEqual(['.ai-sdlc/_decisions/DEC-0055.yaml', 'docs/spikes/venue-time-validation.md']);
    expect(c.query).toMatch(/Polymarket closed markets/);
    expect(c.query).not.toMatch(/venue-time-validation/);
  });
});

describe('score', () => {
  const expected = new Set(['a', 'b']);
  test('a miss scores zero everywhere', () => {
    expect(score(['x', 'y', 'z'], expected)).toEqual({ hit: 0, recall: 0, precision: 0, mrr: 0 });
  });

  test('a first-place hit scores MRR 1; recall is capped at the expected size', () => {
    const s = score(['a', 'x', 'b'], expected);
    expect(s).toMatchObject({ hit: 1, mrr: 1 });
    expect(s.recall).toBe(1);
    expect(s.precision).toBeCloseTo(2 / 3);
  });

  test('MRR reflects the rank of the first expected doc', () => {
    expect(score(['x', 'y', 'a'], expected).mrr).toBeCloseTo(1 / 3);
  });
});

describe('run', () => {
  test('the index finds the cited spike for the task and the report formats both scopes', async () => {
    const db = path.join(root, '.cache', 'i.sqlite');
    updateIndex(root, { dbPath: db });
    const out = await run(root, { dbPath: db });
    expect(out.cases).toBe(1);
    const fts = out.results.find((r) => r.scope === 'md' && r.system === 'fts' && r.type === 'all');
    expect(fts).toMatchObject({ n: 1, hit5: 1 });
    const text = format(out);
    expect(text).toMatch(/scope: md/);
    expect(text).toMatch(/scope: all/);
    expect(text).toMatch(/baseline/);
  });
});
