const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { designInterviewIssues: gate } = require(path.join(ROOT, 'decision-engine', 'design-interview.js'));
// The precedent topic has its own tests below; the rest exercise the other topics.
const designInterviewIssues = (content, opts = {}) => gate(content, { precedent: false, ...opts });

const HEADER = '| Question | Answer | Answered by | Date |\n|---|---|---|---|';
const rows = {
  why: '| Why are we building this and what does the business get? | Operators cannot see exposure across venues today, so they check by hand. | Stefan | 2026-12-12 |',
  alt: '| Which alternatives were considered and why did they lose? | A venue-side report was rejected: it lags the book by minutes. | Stefan | 2026-12-12 |',
  cost: '| What does a wrong or failed outcome cost? | A stale exposure figure means an over-sized order on firm money. | Stefan | 2026-12-12 |',
  prec: '| What have we or others already built that solves this, and what did we learn? | The Kalshi client already paces by token cost; we reuse its gate. | Stefan | 2026-12-12 |',
  assumed: '| Which external venue behaviour is assumed? | Kalshi settles within a minute of resolution; seen on three markets. | Stefan | 2026-12-12 |',
};
const interview = (...keys) => [HEADER, ...keys.map((k) => rows[k])].join('\n');

describe('designInterviewIssues', () => {
  test('answers to why, alternatives and failure cost pass an internal design', () => {
    expect(designInterviewIssues(interview('why', 'alt', 'cost'))).toEqual([]);
  });

  test('an external design also needs the assumed-behaviour answer', () => {
    const issues = designInterviewIssues(interview('why', 'alt', 'cost'), { external: true });
    expect(issues.map((i) => i.code)).toEqual(['design-interview-topic-missing']);
    expect(issues[0].message).toMatch(/outside systems/);
  });

  test('an external design with all four answers passes', () => {
    expect(designInterviewIssues(interview('why', 'alt', 'cost', 'assumed'), { external: true })).toEqual([]);
  });

  test('no table is blocked', () => {
    expect(designInterviewIssues('We talked about it.')[0].code).toBe('design-interview-no-table');
  });

  test('a table without an Answered by column is blocked', () => {
    const t = '| Question | Answer |\n|---|---|\n| Why is this built? | Because operators asked for it repeatedly. |';
    expect(designInterviewIssues(t)[0].code).toBe('design-interview-no-answerer');
  });

  test('a missing topic is named', () => {
    const issues = designInterviewIssues(interview('why', 'cost'));
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/alternatives/);
  });

  test('a short or placeholder answer does not count', () => {
    const t = [HEADER, '| Why is this built? | TBD | Stefan | 2026-12-12 |', rows.alt, rows.cost].join('\n');
    const issues = designInterviewIssues(t);
    expect(issues.map((i) => i.code)).toEqual(['design-interview-topic-missing']);
    expect(issues[0].message).toMatch(/business/);
  });

  test.each([['Claude'], ['architect-review agent'], ['']])('an answer attributed to "%s" is not a human answer', (who) => {
    const t = [HEADER, rows.why.replace('Stefan', who), rows.alt, rows.cost].join('\n');
    expect(designInterviewIssues(t).map((i) => i.code)).toEqual(['design-interview-agent-answer']);
  });
});

describe('designInterviewIssues — precedent topic', () => {
  test('a design that has not opted out needs the precedent answer', () => {
    const issues = gate(interview('why', 'alt', 'cost'));
    expect(issues.map((i) => i.code)).toEqual(['design-interview-topic-missing']);
    expect(issues[0].message).toMatch(/already built/);
  });

  test('the precedent answer satisfies it, and is not mistaken for the why question', () => {
    expect(gate(interview('why', 'alt', 'cost', 'prec'))).toEqual([]);
    const noWhy = gate(interview('alt', 'cost', 'prec'));
    expect(noWhy.map((i) => i.message).join(' ')).toMatch(/business/);
  });

  test('opting out of prior art drops the topic', () => {
    expect(gate(interview('why', 'alt', 'cost'), { precedent: false })).toEqual([]);
  });
});
