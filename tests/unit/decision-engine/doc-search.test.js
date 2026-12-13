const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { createDocSearch, docsSearch, docsRead, relatedKnowledge, closeServices } = require(path.join(ROOT, 'decision-engine', 'doc-search.js'));
const { updateIndex, embedIndex } = require(path.join(ROOT, 'decision-engine', 'doc-index.js'));
const { MODEL } = require(path.join(ROOT, 'decision-engine', 'doc-vectors.js'));
const { handle, TOOLS } = require(path.join(ROOT, 'mcp', 'context-server.js'));

let root;
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const cfg = () => ({ mode: 'keyword' });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'docsearch-'));
  write('docs/spikes/kalshi-candle-cost.md', '# Spike: Kalshi candle cost\n\n## Result\nEvery Kalshi candlesticks request answered x-ratelimit-cost 50, so the limiter must spend 50 tokens per candle request.\n');
  write('docs/design/old-limiter.md', '---\nstatus: superseded\nsupersededBy: docs/design/limiter.md\n---\n\n# Old limiter\n\n## Limits\nThe Kalshi limiter spends one token per request whatever the candlesticks endpoint costs.\n');
  write('docs/prd/exposure.md', '# PRD: Exposure\n\n## Problem\nOperators re-check Kalshi exposure by hand every morning before sizing orders on the venue.\n');
});
afterEach(async () => { await closeServices(); fs.rmSync(root, { recursive: true, force: true }); });

describe('docsSearch / docsRead', () => {
  test('builds the index on first use and returns ranked sections with path, heading, kind and snippet', async () => {
    const text = await docsSearch(root, { query: 'Kalshi candlesticks x-ratelimit-cost token per request' }, cfg());
    expect(text).toMatch(/keyword ranking/);
    expect(text).toContain('1. docs/spikes/kalshi-candle-cost.md › ');
    expect(text).toMatch(/\[spikes/);
    expect(fs.existsSync(path.join(root, '.ai-sdlc', 'index', 'docs.sqlite'))).toBe(true);
  });

  test('the cache directory ignores itself so the sqlite file is never committed', async () => {
    await docsSearch(root, { query: 'Kalshi candle' }, cfg());
    expect(fs.readFileSync(path.join(root, '.ai-sdlc', 'index', '.gitignore'), 'utf8')).toMatch(/docs\.sqlite\*/);
  });

  test('a superseded doc is flagged as history', async () => {
    const text = await docsSearch(root, { query: 'Kalshi limiter one token per request candlesticks endpoint', limit: 5 }, cfg());
    expect(text).toMatch(/docs\/design\/old-limiter\.md[^\n]*SUPERSEDED/);
  });

  test('kinds narrow the search; limit is clamped', async () => {
    const text = await docsSearch(root, { query: 'Kalshi', kinds: ['prd'], limit: 99 }, cfg());
    expect(text).toContain('docs/prd/exposure.md');
    expect(text).not.toContain('docs/spikes/');
  });

  test('empty query, no hit and unknown path each say what to do', async () => {
    expect(await docsSearch(root, { query: '  ' }, cfg())).toMatch(/Give a query/);
    expect(await docsSearch(root, { query: 'zzqx vvkw' }, cfg())).toMatch(/Nothing in the indexed docs/);
    expect(docsRead(root, {}, cfg())).toMatch(/Give a path/);
    expect(docsRead(root, { path: 'docs/none.md' }, cfg())).toMatch(/No section/);
  });

  test('docsRead returns a doc, or just the section whose heading matches', async () => {
    await docsSearch(root, { query: 'Kalshi' }, cfg());
    expect(docsRead(root, { path: 'docs/spikes/kalshi-candle-cost.md', heading: 'Result' }, cfg())).toMatch(/x-ratelimit-cost 50/);
  });

  test('new docs appear after the refresh window and an edit is searchable', async () => {
    const svc = createDocSearch(root, { mode: 'keyword', refreshMs: 0 });
    await svc.search('Kalshi');
    write('docs/guides/new-guide.md', '# New guide\n\n## Quokka\nThe quokka_widget_protocol describes how widgets are paced across venues each morning.\n');
    expect((await svc.search('quokka_widget_protocol'))[0].path).toBe('docs/guides/new-guide.md');
    await svc.close();
  });
});

describe('embedder selection', () => {
  const DIM = MODEL.dim;
  const fakeEmbedder = () => {
    const vec = (t) => { const v = new Float32Array(DIM); for (const w of String(t).toLowerCase().match(/[a-z]+/g) || []) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % DIM, 7)] += 1; const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
    return { model: MODEL, embedDocs: async (t) => t.map(vec), embedQueries: async (t) => t.map(vec), close: async () => {} };
  };

  test('without vectors it stays keyword even when an embedder could load', async () => {
    let loaded = 0;
    const svc = createDocSearch(root, { mode: 'auto', loadEmbedder: async () => { loaded++; return fakeEmbedder(); } });
    expect((await svc.search('Kalshi candlesticks'))[0].mode).toBe('keyword');
    expect(loaded).toBe(0);
    await svc.close();
  });

  test('with committed vectors and a loadable embedder it ranks hybrid, loading the model once', async () => {
    updateIndex(root, {});
    await embedIndex(root, { embedder: fakeEmbedder() });
    let loaded = 0;
    const svc = createDocSearch(root, { mode: 'auto', loadEmbedder: async () => { loaded++; return fakeEmbedder(); } });
    expect((await svc.search('Kalshi candlesticks cost'))[0].mode).toBe('hybrid');
    await svc.search('Kalshi limiter');
    expect(loaded).toBe(1);
    await svc.close();
  });

  test('mode keyword never loads the embedder; a failing loader degrades to keyword', async () => {
    updateIndex(root, {});
    await embedIndex(root, { embedder: fakeEmbedder() });
    let loaded = 0;
    const kw = createDocSearch(root, { mode: 'keyword', loadEmbedder: async () => { loaded++; return fakeEmbedder(); } });
    expect((await kw.search('Kalshi candlesticks'))[0].mode).toBe('keyword');
    expect(loaded).toBe(0);
    const broken = createDocSearch(root, { mode: 'auto', loadEmbedder: async () => { throw new Error('no runtime'); } });
    expect((await broken.search('Kalshi candlesticks'))[0].mode).toBe('keyword');
  });
});

describe('relatedKnowledge', () => {
  const task = { frontmatter: { title: 'Throttle Kalshi candlesticks by the venue token cost' }, body: 'Candle requests cost venue tokens.', acceptanceCriteria: [{ text: 'The limiter spends 50 tokens per candle request' }] };

  test('lists matching sections as a block and skips docs the spec already carries', async () => {
    const block = await relatedKnowledge(root, task, { config: cfg() });
    expect(block).toMatch(/^RELATED KNOWLEDGE/);
    expect(block).toContain('docs/spikes/kalshi-candle-cost.md');
    const without = await relatedKnowledge(root, task, { exclude: ['docs/spikes/kalshi-candle-cost.md'], config: cfg() });
    expect(without).not.toContain('docs/spikes/kalshi-candle-cost.md');
  });

  test('null when nothing matches or the task has no text', async () => {
    expect(await relatedKnowledge(root, { frontmatter: { title: 'Rename the sidebar zzqx' }, body: '' }, { config: cfg() })).toBeNull();
    expect(await relatedKnowledge(root, { frontmatter: {}, body: '' }, { config: cfg() })).toBeNull();
  });
});

describe('MCP tools', () => {
  test('docs_search and docs_read are registered with required inputs', () => {
    const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
    expect(byName.docs_search.inputSchema.required).toEqual(['query']);
    expect(byName.docs_read.inputSchema.required).toEqual(['path']);
  });

  test('tools/call answers an async tool with a promise of the response, and a sync tool directly', async () => {
    const call = (name, args) => handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, root);
    const pending = call('docs_search', { query: 'Kalshi candlesticks x-ratelimit-cost' });
    expect(typeof pending.then).toBe('function');
    const res = await pending;
    expect(res.result.content[0].text).toContain('docs/spikes/kalshi-candle-cost.md');
    const read = await call('docs_read', { path: 'docs/spikes/kalshi-candle-cost.md' });
    expect(read.result.content[0].text).toMatch(/x-ratelimit-cost 50/);
    expect(call('lessons_lookup', {}).result.content[0].text).toMatch(/No lessons yet/);
  });
});
