const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { evaluateConsistency } = require(path.join(ROOT, 'decision-engine', 'analyze-gate.js'));

function approvedPrd(acLines) {
  return [
    '---', 'status: approved', 'featureId: sso', '---', '', '# PRD: SSO', '',
    '## Problem', 'Users cannot SSO and abandon onboarding.', '',
    '## Target user', 'Enterprise admins at first-run setup.', '',
    '## Success metrics', 'activation +5pp within 30 days.', '',
    '## Scope', 'OAuth login only; SAML deferred to a follow-up.', '',
    '## Non-goals', 'No SAML, no SCIM provisioning, no MFA changes.', '',
    '## User flows', '1. Admin clicks Sign in with SSO', '2. Returns signed in', '',
    '## Acceptance criteria', ...acLines, '',
    '## Edge cases', 'IdP down shows a retry banner; expired nonce restarts login.', '',
    '## Non-functional requirements', 'p95 login under 2s; no tokens in local storage.', '',
    '## Open questions', 'None.', '',
  ].join('\n');
}

function task(acs, refs = ['src/auth.ts']) {
  return {
    frontmatter: { id: 'AISDLC-1', references: refs, specRef: { source: 'prd', featureId: 'sso', artifactPath: 'docs/prd/sso.md' } },
    acceptanceCriteria: acs.map((t) => ({ checked: false, text: t })),
  };
}

describe('evaluateConsistency — enforced tier', () => {
  test('aligned PRD + task + plan is consistent', () => {
    const res = evaluateConsistency({
      prdMarkdown: approvedPrd(['- [ ] logs in', '- [ ] 401 on failure']),
      task: task(['logs in via OAuth', 'failure returns 401']),
      planText: 'Edit src/auth.ts to add the OAuth handler.',
    });
    expect(res.consistent).toBe(true);
    expect(res.checks.find((c) => c.name === 'plan-touches-surfaces').ok).toBe(true);
  });

  test('a task with no specRef fails prd-linked', () => {
    const t = task(['logs in']);
    delete t.frontmatter.specRef;
    const res = evaluateConsistency({ task: t });
    expect(res.consistent).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/prd-linked/);
  });

  test('a draft/invalid PRD fails prd-valid', () => {
    const draft = approvedPrd(['- [ ] logs in']).replace('status: approved', 'status: draft');
    const res = evaluateConsistency({ prdMarkdown: draft, task: task(['logs in']) });
    expect(res.checks.find((c) => c.name === 'prd-valid').ok).toBe(false);
    expect(res.consistent).toBe(false);
  });

  test('a plan that ignores the task surfaces fails plan-touches-surfaces', () => {
    const res = evaluateConsistency({
      prdMarkdown: approvedPrd(['- [ ] logs in']),
      task: task(['logs in'], ['src/auth.ts']),
      planText: 'Refactor the unrelated billing module.',
    });
    expect(res.checks.find((c) => c.name === 'plan-touches-surfaces').ok).toBe(false);
    expect(res.consistent).toBe(false);
  });
});

describe('evaluateConsistency — advisory tier (never blocks)', () => {
  test('fewer task ACs than PRD ACs is an advisory coverage gap, not a block', () => {
    const res = evaluateConsistency({
      prdMarkdown: approvedPrd(['- [ ] logs in', '- [ ] 401 on failure', '- [ ] audit log written']),
      task: task(['logs in via OAuth']),
      planText: 'Edit src/auth.ts.',
    });
    expect(res.consistent).toBe(true); // advisory only
    expect(res.advisory.map((a) => a.code)).toContain('ac-coverage-gap');
  });
});

describe('evaluateConsistency — plan HOW checks (designStyle v2)', () => {
  const prdMarkdown = approvedPrd(['- [ ] logs in', '- [ ] 401 on failure']);
  const HEADER = '| Call | Auth | Rate limit / cost | Pagination | Nullable / optional fields | Errors | Verified |\n|---|---|---|---|---|---|---|';
  const verified = '| GET /v2/markets | key | 200 tokens/s, cost 10 | cursor | closed_time absent while open | 429 | 2026-12-04 curl probe, 3 sample responses |';
  const spiked = '| GET /v2/candlesticks | key | unknown, cost 50? | none | unknown | 429 | AISDLC-0086 spike |';
  const design = (style, ...rows) => [
    '---', `designStyle: ${style}`, '---', '', '# Design', '', '## External contracts', HEADER, ...rows, '',
  ].join('\n');
  const basePlan = 'Edit src/auth.ts. AC1: login via the OAuth handler. AC2: failure returns 401. Calls GET /v2/markets with the cost-10 limiter, closed_time optional, 429 backoff.';
  const run = (planText, designMarkdown) => evaluateConsistency({ prdMarkdown, task: task(['logs in', 'failure returns 401']), planText, designMarkdown });
  const byName = (res, name) => res.checks.find((c) => c.name === name);

  test('a plan that maps every AC and names every verified call passes', () => {
    const res = run(basePlan, design('v2', verified));
    expect(res.consistent).toBe(true);
    expect(byName(res, 'plan-maps-acs').ok).toBe(true);
    expect(byName(res, 'plan-handles-external-calls').ok).toBe(true);
    expect(byName(res, 'plan-confirms-provisional-contracts')).toBeUndefined();
  });

  test('an AC the plan never names is blocked', () => {
    const res = run(basePlan.replace('AC2: failure returns 401. ', ''), design('v2', verified));
    expect(byName(res, 'plan-maps-acs').ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/AC2/);
  });

  test('an external call the plan never mentions is blocked', () => {
    const res = run(basePlan.replace('GET /v2/markets', 'the listing endpoint'), design('v2', verified));
    expect(byName(res, 'plan-handles-external-calls').ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/GET \/v2\/markets/);
  });

  test('a provisional call without an operator confirmation is blocked', () => {
    const res = run(`${basePlan} Also GET /v2/candlesticks.`, design('v2', verified, spiked));
    expect(byName(res, 'plan-confirms-provisional-contracts').ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/operator has not confirmed.*candlesticks/);
  });

  test('a confirmation by a person unblocks it; one by an agent does not', () => {
    const plan = (who) => `${basePlan} Also GET /v2/candlesticks.\n\n## Operator confirmations\n| Call | Confirmation | Confirmed by | Date |\n|---|---|---|---|\n| GET /v2/candlesticks | Build on cost 50 as the spike measured it | ${who} | 2026-12-12 |\n\n## Notes\nx`;
    expect(run(plan('Stefan'), design('v2', verified, spiked)).consistent).toBe(true);
    expect(byName(run(plan('claude agent'), design('v2', verified, spiked)), 'plan-confirms-provisional-contracts').ok).toBe(false);
  });

  test('a legacy design skips the HOW checks with an advisory', () => {
    const res = run('Edit src/auth.ts only.', design('', verified));
    expect(res.consistent).toBe(true);
    expect(res.advisory.map((a) => a.code)).toContain('plan-checks-legacy');
  });

  test('no design supplied means no HOW checks', () => {
    expect(run('Edit src/auth.ts only.', '').checks.map((c) => c.name)).not.toContain('plan-maps-acs');
  });
});

describe('evaluateConsistency — plan follows the design\'s internal precedents', () => {
  const prdMarkdown = approvedPrd(['- [ ] logs in', '- [ ] 401 on failure']);
  const design = [
    '---', 'designStyle: v2', '---', '', '# Design', '', '## Prior art',
    '| Precedent | Kind | What it does | We take | We reject (and why) | Evidence |', '|---|---|---|---|---|---|',
    '| Kalshi client pacing | internal | host limiter gate | the shared gate and breaker | one token per request | internal/venue/hostlimit/gate.go |', '',
  ].join('\n');
  const plan = (extra = '') => `Edit src/auth.ts. AC1: login. AC2: 401 on failure. ${extra}`;
  const run = (planText) => evaluateConsistency({ prdMarkdown, task: task(['logs in', 'failure returns 401']), planText, designMarkdown: design });

  test('a plan that never names the sibling implementation is blocked', () => {
    const res = run(plan());
    expect(res.checks.find((c) => c.name === 'plan-follows-precedent').ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/internal\/venue\/hostlimit\/gate\.go/);
  });

  test('naming the path, or just its file, satisfies it', () => {
    expect(run(plan('Follow internal/venue/hostlimit/gate.go, except weighted costs.')).consistent).toBe(true);
    expect(run(plan('Reuse gate.go and add per-endpoint cost.')).consistent).toBe(true);
  });
});
