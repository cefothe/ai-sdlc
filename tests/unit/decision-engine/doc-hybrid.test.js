const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { updateIndex, embedIndex, searchHybrid, searchDocs, subQueriesOf } = require(path.join(ROOT, 'decision-engine', 'doc-index.js'));
const { MODEL, readVectors } = require(path.join(ROOT, 'decision-engine', 'doc-vectors.js'));

// A deterministic stand-in for the model: words map to concept dimensions, so synonyms
// ("throttle", "pace", "limiter") embed alike while sharing no keyword.
const DIM = 16;
const CONCEPTS = { throttle: 'limit', pace: 'limit', limiter: 'limit', budget: 'limit', cost: 'price', charge: 'price', tokens: 'price', candle: 'candle', candlesticks: 'candle', order: 'order', book: 'order', depth: 'order' };
const slot = (w) => [...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % DIM, 7);
function embedOne(text) {
  const v = new Float32Array(DIM);
  for (const w of String(text).toLowerCase().match(/[a-z]+/g) || []) v[slot(CONCEPTS[w] || w)] += 1;
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
const model = { ...MODEL, id: 'fake/concepts', dim: DIM };
const makeEmbedder = () => {
  const calls = { docs: 0, queries: 0 };
  return { model, calls, embedDocs: async (t) => { calls.docs += t.length; return t.map(embedOne); }, embedQueries: async (t) => { calls.queries += t.length; return t.map(embedOne); } };
};

let root; let db; let vf;
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hybrid-'));
  db = path.join(root, '.cache', 'docs.sqlite');
  vf = path.join(root, '.ai-sdlc', 'index', 'vectors', 'fake.jsonl');
  write('docs/spikes/venue-pacing.md', '# Venue pacing\n\n## Finding\nThe limiter must pace candle calls by what the venue charges per call, not one token each.\n');
  write('docs/guides/orderbook.md', '# Orderbook\n\n## Depth\nSnapshots of the order book depth are replayed after a socket reconnect to rebuild every level.\n');
  write('docs/guides/unrelated.md', '# Unrelated\n\n## Notes\nThe back office renders a sidebar with six sections and one table vocabulary for every screen.\n');
  updateIndex(root, { dbPath: db });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('embedIndex', () => {
  test('embeds every section once, writes the pinned header and sorted lines, and reuses on the next pass', async () => {
    const e = makeEmbedder();
    const first = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    expect(first).toMatchObject({ embedded: first.total, reused: 0, dropped: 0 });
    const lines = fs.readFileSync(vf, 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0]).model).toBe('fake/concepts');
    const hashes = lines.slice(1).map((l) => JSON.parse(l).h);
    expect(hashes).toEqual([...hashes].sort());

    const again = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    expect(again).toMatchObject({ embedded: 0, reused: first.total });
    expect(e.calls.docs).toBe(first.total);
  });

  test('an edited doc embeds only its changed sections; gc drops vectors nothing references', async () => {
    const e = makeEmbedder();
    const first = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    write('docs/guides/unrelated.md', '# Unrelated\n\n## Notes\nThe back office now renders a sidebar with seven sections and a shared table vocabulary.\n');
    updateIndex(root, { dbPath: db });
    const next = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    expect(next.embedded).toBe(1);
    expect(readVectors(vf, model).map.size).toBe(first.total + 1);
    const gc = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e, gc: true });
    expect(gc.dropped).toBe(1);
    expect(readVectors(vf, model).map.size).toBe(first.total);
  });

  test('a file from another model is replaced, not mixed', async () => {
    const e = makeEmbedder();
    await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    const other = { ...makeEmbedder(), model: { ...model, revision: 'v2' } };
    const r = await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: other });
    expect(r.reused).toBe(0);
    expect(JSON.parse(fs.readFileSync(vf, 'utf8').split('\n')[0]).revision).toBe('v2');
  });

  test('progress is reported per checkpoint', async () => {
    const seen = [];
    await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: makeEmbedder(), checkpoint: 2, onProgress: (p) => seen.push(p.done) });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBeGreaterThanOrEqual(seen[0]);
  });
});

describe('searchHybrid', () => {
  const query = 'throttle the candlesticks by what each charge costs';

  test('keyword ranking misses a paraphrase that shares no words; hybrid finds it first', async () => {
    const kw = searchDocs(root, 'throttle candlesticks budget cost', { dbPath: db });
    expect(kw.map((r) => r.path)).not.toContain('docs/spikes/venue-pacing.md');
    const e = makeEmbedder();
    await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    const [top] = await searchHybrid(root, 'throttle candlesticks budget cost', { dbPath: db, vectorsFile: vf, embedder: e });
    expect(top.path).toBe('docs/spikes/venue-pacing.md');
    expect(top.mode).toBe('hybrid');
  });

  test('vector mode ranks by similarity alone', async () => {
    const e = makeEmbedder();
    await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    const r = await searchHybrid(root, query, { dbPath: db, vectorsFile: vf, embedder: e, mode: 'vector' });
    expect(r[0].path).toBe('docs/spikes/venue-pacing.md');
    expect(r[0].mode).toBe('vector');
  });

  test('without an embedder, or without vectors, it falls back to keyword ranking', async () => {
    const kw = await searchHybrid(root, 'order book depth reconnect', { dbPath: db, vectorsFile: vf });
    expect(kw[0]).toMatchObject({ path: 'docs/guides/orderbook.md', mode: 'keyword' });
    const noVectors = await searchHybrid(root, 'order book depth reconnect', { dbPath: db, vectorsFile: vf, embedder: makeEmbedder() });
    expect(noVectors[0].mode).toBe('keyword');
  });

  test('extra sub-queries are embedded as well', async () => {
    const e = makeEmbedder();
    await embedIndex(root, { dbPath: db, vectorsFile: vf, embedder: e });
    e.calls.queries = 0;
    await searchHybrid(root, 'short', { dbPath: db, vectorsFile: vf, embedder: e, subQueries: ['AC one', 'AC two'] });
    expect(e.calls.queries).toBe(3);
  });

  test('an unindexed repo returns nothing', async () => {
    expect(await searchHybrid(root, 'anything at all here', { dbPath: path.join(root, 'none.sqlite') })).toEqual([]);
  });
});

describe('subQueriesOf', () => {
  test('a long query adds its lead; extras are appended and the list is capped', () => {
    expect(subQueriesOf('x'.repeat(500)).map((q) => q.length)).toEqual([500, 300]);
    expect(subQueriesOf('short', ['a', 'b'])).toEqual(['short', 'a', 'b']);
    expect(subQueriesOf('q', Array.from({ length: 20 }, (_, i) => `e${i}`)).length).toBe(6);
  });
});
