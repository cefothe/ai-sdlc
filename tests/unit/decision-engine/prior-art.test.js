const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { priorArtIssues, priorArtOptedOut, internalPrecedents, repoPathOf } = require(path.join(ROOT, 'decision-engine', 'prior-art.js'));

const HEADER = '| Precedent | Kind | What it does | We take | We reject (and why) | Evidence |\n|---|---|---|---|---|---|';
const ext = (name, evidence = 'https://nautilustrader.io/docs/execution') =>
  `| ${name} | external | order state machine | reconcile by the venue order id | its in-memory cache, ours must survive a restart | ${evidence} |`;
const int = (name = 'Kalshi client pacing', evidence = '`internal/venue/hostlimit/gate.go`') =>
  `| ${name} | internal | host limiter gates every Kalshi request | the shared gate and its 429 breaker | one token per request, wrong for weighted endpoints | ${evidence} |`;
const table = (...rows) => [HEADER, ...rows].join('\n');
const exists = (set) => (rel) => set.includes(rel);
const codes = (content, opts) => priorArtIssues(content, opts).map((i) => i.code);

describe('priorArtIssues', () => {
  test('two external and one internal precedent with judgement and evidence pass', () => {
    expect(priorArtIssues(table(ext('NautilusTrader'), ext('hummingbot', 'https://hummingbot.org/connectors'), int()), { pathExists: exists(['internal/venue/hostlimit/gate.go']) })).toEqual([]);
  });

  test('no table is blocked', () => {
    expect(codes('We looked around and it is fine.')).toEqual(['prior-art-no-table']);
  });

  test('too few external or internal precedents are each reported', () => {
    expect(codes(table(ext('NautilusTrader'), int()))).toEqual(['prior-art-too-few-external']);
    expect(codes(table(ext('A'), ext('B', 'https://b.example/docs')))).toEqual(['prior-art-too-few-internal']);
  });

  test('a "No … precedent: searched" line waives the count, but only with the searches named', () => {
    const rows = table(ext('A'), ext('B', 'https://b.example/docs'));
    expect(codes(`${rows}\nNo internal precedent: searched internal/ and cmd/ for limiter and gate users, none for this venue`)).toEqual([]);
    expect(codes(`${rows}\nNo internal precedent: none`)).toEqual(['prior-art-too-few-internal']);
  });

  test('a row that does not say what we take and reject is blocked', () => {
    const bare = '| NautilusTrader | external | order engine | - | TBD | https://nautilustrader.io |';
    expect(codes(table(bare, ext('B', 'https://b.example/docs'), int())).filter((c) => c === 'prior-art-no-judgement')).toHaveLength(2);
  });

  test('a bad kind is blocked', () => {
    expect(codes(table('| X | maybe | does a thing | adopt the retry policy | none of its caching | https://x.example |'))).toContain('prior-art-bad-kind');
  });

  test('an external precedent needs a URL or a docs path', () => {
    expect(codes(table(ext('A', 'a blog post I read'), ext('B', 'docs/spikes/prior-art-b.md'), int()))).toEqual(['prior-art-external-no-source']);
  });

  test('an internal precedent needs a path that exists in the repo', () => {
    const all = [ext('A'), ext('B', 'https://b.example/docs')];
    expect(codes(table(...all, int('Sibling', 'the old client')))).toEqual(['prior-art-internal-no-path']);
    expect(codes(table(...all, int()), { pathExists: exists([]) })).toEqual(['prior-art-internal-path-missing']);
    expect(codes(table(...all, int('Sibling', 'internal/venue/hostlimit/gate.go:42')), { pathExists: exists(['internal/venue/hostlimit/gate.go']) })).toEqual([]);
  });
});

describe('helpers', () => {
  test('priorArt: none opts out', () => {
    expect(priorArtOptedOut({ priorArt: 'none' })).toBe(true);
    expect(priorArtOptedOut({ priorArt: 'required' })).toBe(false);
    expect(priorArtOptedOut({})).toBe(false);
  });

  test('internalPrecedents lists the sibling implementations with their repo paths', () => {
    expect(internalPrecedents(table(ext('A'), int('Kalshi pacing', '`internal/venue/hostlimit/gate.go`')))).toEqual([{ name: 'Kalshi pacing', path: 'internal/venue/hostlimit/gate.go' }]);
  });

  test('repoPathOf strips backticks and line suffixes and ignores prose', () => {
    expect(repoPathOf('`cmd/ingest/settings.go:12-20`')).toBe('cmd/ingest/settings.go');
    expect(repoPathOf('the old client')).toBeNull();
  });
});
