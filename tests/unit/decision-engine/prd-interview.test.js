const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { prdInterviewIssues, prdIsExternal } = require(path.join(ROOT, 'decision-engine', 'prd-interview.js'));
const { evaluatePrd, REQUIRED_SECTIONS } = require(path.join(ROOT, 'decision-engine', 'prd-gate.js'));

const HEADER = '| Question | Answer | Answered by | Date |\n|---|---|---|---|';
const rows = {
  cost: '| Who is hurt by this today, and what does it cost them? | Operators re-check exposure by hand: about 40 minutes a day each. | Stefan | 2026-12-12 |',
  value: '| What is success worth to the business, and how will we know? | One fewer over-sized order a month, about 5k; tracked by the exposure report. | Stefan | 2026-12-12 |',
  now: '| Why now, what happens if we do not build it? | Order volume doubles in January and the manual check does not scale. | Stefan | 2026-12-12 |',
  alt: '| What else could solve this (buy, a manual process, doing nothing), and why not? | A vendor tool was priced at 3x and cannot read our venue accounts. | Stefan | 2026-12-12 |',
  ext: '| Which outside systems does this depend on, and who owns the access? | Kalshi and Polymarket read APIs; the trading desk owns the keys. | Stefan | 2026-12-12 |',
};
const interview = (...keys) => [HEADER, ...keys.map((k) => rows[k])].join('\n');

describe('prdInterviewIssues', () => {
  test('answers to cost, value, why-now and alternatives pass an internal PRD', () => {
    expect(prdInterviewIssues(interview('cost', 'value', 'now', 'alt'))).toEqual([]);
  });

  test('an external PRD also needs the dependency answer', () => {
    const issues = prdInterviewIssues(interview('cost', 'value', 'now', 'alt'), { external: true });
    expect(issues.map((i) => i.code)).toEqual(['prd-interview-topic-missing']);
    expect(issues[0].message).toMatch(/outside systems/);
  });

  test('all five answers pass an external PRD', () => {
    expect(prdInterviewIssues(interview('cost', 'value', 'now', 'alt', 'ext'), { external: true })).toEqual([]);
  });

  test.each([['cost', /who is hurt/], ['value', /success is worth/], ['now', /why now/], ['alt', /what else could solve/]])('a missing %s answer is named', (drop, re) => {
    const keys = ['cost', 'value', 'now', 'alt'].filter((k) => k !== drop);
    const issues = prdInterviewIssues(interview(...keys));
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(re);
  });

  test('"why not" in the alternatives question does not satisfy why-now', () => {
    const issues = prdInterviewIssues(interview('cost', 'value', 'alt'));
    expect(issues.map((i) => i.message).join(' ')).toMatch(/why now/);
  });

  test('no table, a short answer and an agent answerer are each blocked', () => {
    expect(prdInterviewIssues('We talked.')[0].code).toBe('prd-interview-no-table');
    const short = [HEADER, rows.cost.replace(/\| Operators[^|]*\|/, '| TBD |'), rows.value, rows.now, rows.alt].join('\n');
    expect(prdInterviewIssues(short).map((i) => i.code)).toEqual(['prd-interview-topic-missing']);
    const agent = [HEADER, rows.cost.replace('Stefan', 'product-manager agent'), rows.value, rows.now, rows.alt].join('\n');
    expect(prdInterviewIssues(agent).map((i) => i.code)).toEqual(['prd-interview-agent-answer']);
  });
});

describe('prdIsExternal', () => {
  test('the text and labels decide', () => {
    expect(prdIsExternal({}, 'Reads the Kalshi venue API every minute.')).toBe(true);
    expect(prdIsExternal({ labels: ['integration'] }, '')).toBe(true);
    expect(prdIsExternal({}, 'A settings page.')).toBe(false);
  });
});

describe('evaluatePrd — interviewStyle v2', () => {
  const bodies = {
    Problem: 'Operators re-check exposure by hand and miss a drift.',
    'Target user': 'Trading operators during the daily check.',
    'Success metrics': 'Manual checks 40 min/day -> under 5 min; p95 report < 2s.',
    Scope: 'A read-only exposure report per portfolio.',
    'Non-goals': 'No automatic orders, no new venues in this feature.',
    'User flows': '1. Open the report\n2. Pick a portfolio\n3. Read exposure',
    'Acceptance criteria': '- [ ] The report shows exposure per venue. Why: operators size orders from it.\n- [ ] A stale mark shows n/a. Why: a zero would hide the gap.',
    'Edge cases': 'Venue down: show the last mark and its age.',
    'Non-functional requirements': 'p95 report under 2 seconds on 10k positions.',
    'Open questions': 'None.',
  };
  const prd = ({ interviewStyle = 'v2', section = '' } = {}) => [
    '---', 'status: approved', 'featureId: exposure', 'acStyle: v2', ...(interviewStyle ? [`interviewStyle: ${interviewStyle}`] : []), '---', '', '# PRD: Exposure', '',
    ...REQUIRED_SECTIONS.flatMap((n) => [`## ${n}`, bodies[n], '']), section,
  ].join('\n');
  const codes = (md) => evaluatePrd(md).substanceIssues.map((i) => i.code);

  test('a v2 PRD without the interview is blocked', () => {
    expect(codes(prd())).toContain('prd-interview-missing');
    expect(evaluatePrd(prd()).valid).toBe(false);
  });

  test('a v2 PRD with a full interview passes the interview checks', () => {
    const md = prd({ section: `## Discovery interview\n${interview('cost', 'value', 'now', 'alt')}\n` });
    expect(codes(md).filter((c) => c.startsWith('prd-interview'))).toEqual([]);
  });

  test('a legacy PRD is not held to the interview and gets an advisory', () => {
    const r = evaluatePrd(prd({ interviewStyle: '' }));
    expect(r.substanceIssues.map((i) => i.code)).not.toContain('prd-interview-missing');
    expect(r.advisory.map((a) => a.code)).toContain('interview-style-legacy');
  });
});
