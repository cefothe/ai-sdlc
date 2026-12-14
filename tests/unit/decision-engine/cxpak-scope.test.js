const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { scopesForTask, componentDirs } = require(path.join(ROOT, 'decision-engine', 'cxpak-scope.js'));
const adapter = require(path.join(ROOT, 'adapters', 'claude-code-spawner.js'));
const { architectureDoc, writeComponentDocs } = require(path.join(ROOT, 'tests', 'helpers', 'architecture-doc.js'));

let root;
const touch = (rel) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), 'x\n'); };
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxscope-'));
  fs.mkdirSync(path.join(root, 'docs', 'architecture'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'architecture', 'overview.md'), architectureDoc());
  writeComponentDocs(root);
  ['web/app.tsx', 'services/orders/place.ts', 'services/orders/cancel.ts', 'services/payments/charge.ts', 'tools/misc/run.sh', '.ai-sdlc/_decisions/DEC-0001.yaml'].forEach(touch);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const task = (...references) => ({ frontmatter: { title: 'T', references } });

describe('scopesForTask', () => {
  test('component code directories come from the architecture overview, endpoints excluded', () => {
    expect(componentDirs(root).sort()).toEqual(['services/orders', 'services/payments', 'web']);
  });

  test('a task is scoped to the component directories its code references belong to, most-referenced first', () => {
    const s = scopesForTask(root, task('services/orders/place.ts', 'services/orders/cancel.ts', 'services/payments/charge.ts', 'docs/design/x.md'));
    expect(s.map((x) => x.path)).toEqual(['services/orders', 'services/payments']);
  });

  test('a reference outside every component falls back to its own directory', () => {
    expect(scopesForTask(root, task('tools/misc/run.sh')).map((x) => x.path)).toEqual(['tools/misc']);
  });

  test('docs, urls, parent paths, the process dir and missing dirs are never a scope; the cap holds', () => {
    expect(scopesForTask(root, task('docs/a.md', 'https://x.example/y/z', '../escape/x.go', '.ai-sdlc/_decisions/DEC-0001.yaml', 'nowhere/at/all.go'))).toEqual([]);
    const many = ['web/app.tsx', 'services/orders/place.ts', 'services/payments/charge.ts', 'tools/misc/run.sh'];
    expect(scopesForTask(root, task(...many), { max: 2 })).toHaveLength(2);
  });

  test('no references, or no architecture overview, still scopes by directory', () => {
    expect(scopesForTask(root, { frontmatter: { title: 'T' } })).toEqual([]);
    fs.rmSync(path.join(root, 'docs'), { recursive: true });
    expect(scopesForTask(root, task('services/orders/place.ts')).map((x) => x.path)).toEqual(['services/orders']);
  });
});

describe('makeCxpakFetcher with a repo root', () => {
  const recorder = () => { const calls = []; return { calls, exec: (cmd, args) => { calls.push(args); return `## overview for ${args.includes('--workspace') ? args[args.indexOf('--workspace') + 1] : 'whole repo'}`; } }; };

  test('scopes the overview per derived directory, splitting the budget, and says so', async () => {
    const r = recorder();
    const ctx = await adapter.makeCxpakFetcher({ exec: r.exec, root, tokens: '6k' })(task('services/orders/place.ts', 'services/payments/charge.ts'));
    expect(r.calls.map((a) => a[a.indexOf('--workspace') + 1])).toEqual(['services/orders', 'services/payments']);
    expect(r.calls[0][r.calls[0].indexOf('--tokens') + 1]).toBe('3000');
    expect(ctx).toMatch(/Scoped to the directories this task's code references belong to: services\/orders, services\/payments/);
    expect(ctx).toContain('### Scope services/orders');
  });

  test('when every scoped call fails it falls back to the whole-repo overview', async () => {
    const calls = [];
    const exec = (cmd, args) => { calls.push(args); return args.includes('--workspace') ? '' : '## whole repo'; };
    const ctx = await adapter.makeCxpakFetcher({ exec, root })(task('services/orders/place.ts'));
    expect(calls[calls.length - 1]).not.toContain('--workspace');
    expect(ctx).toContain('whole repo');
  });

  test('declared monorepo projects still win over derived scopes, and a task without references is unscoped', async () => {
    const r = recorder();
    const projects = [{ name: 'orders', path: 'services/orders' }];
    await adapter.makeCxpakFetcher({ exec: r.exec, root, projects })(task('services/orders/place.ts', 'web/app.tsx'));
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('services/orders');
    const r2 = recorder();
    await adapter.makeCxpakFetcher({ exec: r2.exec, root })({ frontmatter: { title: 'T' } });
    expect(r2.calls[0]).not.toContain('--workspace');
  });

  test('without a root the fetcher behaves as before', async () => {
    const r = recorder();
    await adapter.makeCxpakFetcher({ exec: r.exec })(task('services/orders/place.ts'));
    expect(r.calls[0]).not.toContain('--workspace');
  });
});
