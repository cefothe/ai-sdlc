const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { formatReferenceContext, referenceLookup, indexReferenceDocs, selectReferenceDocs, listReferenceFiles } = require(path.join(ROOT, 'decision-engine', 'reference-docs.js'));
const { buildSpecForTask } = require(path.join(ROOT, 'decision-engine', 'spec-context.js'));
const { loadFlowConfig } = require(path.join(ROOT, 'pipeline', 'flow-config.js'));

const KALSHI_SPIKE = `# Spike: Kalshi candle request cost

Run 2026-12-04 against the Kalshi trade API with curl.

## Question
Does a candlestick request cost the same tokens as an ordinary Kalshi request?

## Result
Every Kalshi candlestick request answered x-ratelimit-cost 50, so the limiter must spend 50 tokens per candle request.

## Notes
Raw headers were recorded in the run log.
`;
const POLY_GUIDE = '# Polymarket field mapping\n\n## Verified\nclosedTime is the close time of a closed Polymarket market; endDate is the scheduled end.\n';

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'refdocs-'));
  for (const [rel, text] of [
    ['docs/spikes/kalshi-candle-cost.md', KALSHI_SPIKE],
    ['docs/guides/polymarket-field-mapping.md', POLY_GUIDE],
    ['docs/spikes/_reference/ignored.md', '# private\n'],
    ['docs/spikes/fixtures/response.json', '{}'],
    ['docs/validation/AISDLC-0067/README.md', '# Oracle counts\n\n## Result\nThe catalog oracle counts match.\n'],
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('listReferenceFiles / indexReferenceDocs', () => {
  test('lists markdown under the dirs, recursively, skipping underscore-prefixed and non-markdown files', () => {
    expect(listReferenceFiles(root)).toEqual([
      'docs/guides/polymarket-field-mapping.md',
      'docs/spikes/kalshi-candle-cost.md',
      'docs/validation/AISDLC-0067/README.md',
    ]);
  });

  test('a missing dir is skipped, not an error', () => {
    expect(listReferenceFiles(root, ['docs/nope', 'docs/guides'])).toEqual(['docs/guides/polymarket-field-mapping.md']);
  });

  test('a dir that escapes the root is ignored', () => {
    expect(listReferenceFiles(root, ['../..'])).toEqual([]);
  });

  test('the index carries title and section headings', () => {
    const doc = indexReferenceDocs(root).find((d) => d.path.endsWith('kalshi-candle-cost.md'));
    expect(doc.title).toBe('Spike: Kalshi candle request cost');
    expect(doc.sections).toEqual(expect.arrayContaining(['Question', 'Result']));
  });
});

describe('selectReferenceDocs', () => {
  test('selects a doc whose name shares three distinctive terms, as a name-tier match', () => {
    const picked = selectReferenceDocs(indexReferenceDocs(root), 'Throttle Kalshi candle request cost per token');
    expect(picked.map((d) => [d.path, d.tier])).toEqual([['docs/spikes/kalshi-candle-cost.md', 'name']]);
  });

  test('two shared name terms are a coincidence, not a match', () => {
    expect(selectReferenceDocs(indexReferenceDocs(root), 'Throttle Kalshi candle ingestion')).toEqual([]);
  });

  test('a task that cites a doc by path selects it whatever its words', () => {
    const picked = selectReferenceDocs(indexReferenceDocs(root), 'Rename the sidebar. See docs/guides/polymarket-field-mapping.md for the field meanings.');
    expect(picked.map((d) => [d.path, d.tier])).toEqual([['docs/guides/polymarket-field-mapping.md', 'cited']]);
  });

  test('frontmatter topics select a doc whose name shares nothing with the task', () => {
    fs.writeFileSync(path.join(root, 'docs/spikes/probe-2026-12.md'), '---\ntopics: [kalshi, ratelimit]\n---\n# Probe notes\n\n## Result\nCost 50.\n');
    const picked = selectReferenceDocs(indexReferenceDocs(root), 'Spend ratelimit tokens correctly for Kalshi calls');
    expect(picked.map((d) => [d.path, d.tier])).toContainEqual(['docs/spikes/probe-2026-12.md', 'tagged']);
  });

  test('one shared word in a doc name is a coincidence, not a match', () => {
    expect(selectReferenceDocs(indexReferenceDocs(root), 'Show the closed badge on the order ticket')).toEqual([]);
  });

  test('words in a doc body or headings do not select it', () => {
    expect(selectReferenceDocs(indexReferenceDocs(root), 'Raw headers recorded run log notes question result')).toEqual([]);
  });

  test('an unrelated task selects nothing', () => {
    expect(selectReferenceDocs(indexReferenceDocs(root), 'Render the settings page sidebar')).toEqual([]);
  });

  test('maxDocs caps the selection', () => {
    const picked = selectReferenceDocs(indexReferenceDocs(root), 'Kalshi Polymarket candle request closed market oracle counts', { maxDocs: 1 });
    expect(picked).toHaveLength(1);
  });
});

describe('formatReferenceContext', () => {
  const CITED = 'Candle backfill must respect Kalshi request cost. See docs/spikes/kalshi-candle-cost.md.';

  test('a cited doc is rendered in full with the evidence-wins instruction', () => {
    const text = formatReferenceContext(root, [CITED]);
    expect(text).toMatch(/VERIFIED REFERENCE/);
    expect(text).toMatch(/recorded evidence wins/);
    expect(text).toContain('docs/spikes/kalshi-candle-cost.md');
    expect(text).toContain('x-ratelimit-cost 50');
  });

  test('a name-only match is listed as possibly related, never pushed in full', () => {
    const text = formatReferenceContext(root, ['Throttle Kalshi candle request cost per token']);
    expect(text).toMatch(/POSSIBLY RELATED REFERENCE/);
    expect(text).toContain('docs/spikes/kalshi-candle-cost.md');
    expect(text).not.toMatch(/VERIFIED REFERENCE/);
    expect(text).not.toContain('x-ratelimit-cost 50');
  });

  test('returns null when nothing relates', () => {
    expect(formatReferenceContext(root, ['Render the settings page sidebar'])).toBeNull();
  });

  test('a tight budget omits sections by name instead of overflowing', () => {
    const text = formatReferenceContext(root, [CITED], { maxChars: 200 });
    expect(text.length).toBeLessThan(1500);
    expect(text).toMatch(/omitted for budget|truncated/);
  });
});

describe('referenceLookup', () => {
  test('no args lists every reference doc', () => {
    const out = referenceLookup(root, {});
    expect(out).toContain('docs/guides/polymarket-field-mapping.md — Polymarket field mapping');
    expect(out).toContain('docs/validation/AISDLC-0067/README.md');
  });

  test('a query returns the matching docs with their sections', () => {
    const out = referenceLookup(root, { query: 'kalshi candle' });
    expect(out).toContain('docs/spikes/kalshi-candle-cost.md');
    expect(out).not.toContain('polymarket-field-mapping');
  });

  test('a path reads one doc in full', () => {
    expect(referenceLookup(root, { path: 'docs/spikes/kalshi-candle-cost.md' })).toContain('Raw headers were recorded');
  });

  test.each([['../../etc/passwd'], ['docs/prd/anything.md'], ['docs/spikes/../../package.json']])('a path outside the reference dirs (%s) is refused', (p) => {
    expect(referenceLookup(root, { path: p })).toMatch(/is not a reference doc/);
  });

  test('a path to a missing doc says so', () => {
    expect(referenceLookup(root, { path: 'docs/spikes/gone.md' })).toMatch(/No reference doc at/);
  });

  test('an empty repo says where the docs would live', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'refdocs-empty-'));
    try {
      expect(referenceLookup(empty, {})).toMatch(/No reference docs under/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('wiring', () => {
  test('buildSpecForTask appends the reference block for a related task', () => {
    const task = { frontmatter: { title: 'Throttle Kalshi candle requests by token cost' }, body: 'Candle requests cost venue tokens, measured in docs/spikes/kalshi-candle-cost.md.' };
    const spec = buildSpecForTask(root, task);
    expect(spec.referenceInjected).toBe(true);
    expect(spec.text).toContain('VERIFIED REFERENCE');
  });

  test('an unrelated task gets no reference block', () => {
    const spec = buildSpecForTask(root, { frontmatter: { title: 'Rename the sidebar' }, body: 'cosmetic' });
    expect(spec.referenceInjected).toBe(false);
  });

  test('flow config exposes the reference defaults', () => {
    expect(loadFlowConfig(root).reference).toEqual(expect.objectContaining({ dirs: expect.arrayContaining(['docs/spikes']), maxDocs: 3 }));
  });

  test('the MCP server serves reference_lookup', () => {
    const { handle, TOOLS } = require(path.join(ROOT, 'mcp', 'context-server.js'));
    expect(TOOLS.map((t) => t.name)).toContain('reference_lookup');
    const res = handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reference_lookup', arguments: { query: 'kalshi candle' } } }, root);
    expect(res.result.content[0].text).toContain('docs/spikes/kalshi-candle-cost.md');
  });
});
