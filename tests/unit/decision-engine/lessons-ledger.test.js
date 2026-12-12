const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { loadLessons, selectLessons, formatLessonsContext, lessonsLookup, parseProcessMiss, summary } = require(path.join(ROOT, 'decision-engine', 'lessons-ledger.js'));
const { evaluateBug } = require(path.join(ROOT, 'decision-engine', 'bug-gate.js'));
const { buildSpecForTask } = require(path.join(ROOT, 'decision-engine', 'spec-context.js'));

const miss = ({ cls = 'assumption-unverified', why = 'The design assumed ten tokens per request and no probe read the cost header.', lesson = 'Weigh the limiter by the venue per-endpoint cost header, never one token per request.', applies = 'kalshi, rate limit, candles' } = {}) =>
  `\n## Process miss\n- Class: ${cls}\n- Why the process missed it: ${why}\n- Lesson: ${lesson}\n- Applies to: ${applies}\n`;

const bug = ({ id, title, status = 'confirmed', style = 'v2', processMiss = miss() }) => `---
status: ${status}
bugId: ${id}
severity: minor
${style ? `bugStyle: ${style}\n` : ''}---

# Bug: ${title}

## Summary
Candle requests exceed the venue budget because the limiter counts requests.

## Environment
premia-dev, 2026-12-04, live probe of the venue API.

## Steps to reproduce
1. Send 114 candle requests in 6 seconds.

## Expected behavior
No 429 in steady state.

## Actual behavior
79 of 114 answered 429.

## Impact
Wasted requests and a tripped breaker, no wrong data.

## Reproduction
Run \`go test ./internal/venue/hostlimit -run Weighted\` (RED before the fix).

## Suspected cause
The gate spends one token per call whatever the endpoint costs.
${processMiss}`;

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-'));
  fs.mkdirSync(path.join(root, 'docs', 'bugs'), { recursive: true });
  const w = (name, text) => fs.writeFileSync(path.join(root, 'docs', 'bugs', name), text);
  w('kalshi-candle-cost.md', bug({ id: 'kalshi-candle-cost', title: 'every Kalshi candle request costs 50 tokens' }));
  w('polymarket-closed-time.md', bug({ id: 'polymarket-closed-time', title: 'Polymarket closes_at is the scheduled end', processMiss: miss({ cls: 'precedent-ignored', lesson: 'Copy the Kalshi closed-time mapping for every venue; endDate is the schedule, closedTime is the close.', applies: 'polymarket, closes_at, status' }) }));
  w('draft-bug.md', bug({ id: 'draft-bug', title: 'an unconfirmed report', status: 'draft' }));
  w('legacy-bug.md', bug({ id: 'legacy-bug', title: 'an old report', style: '', processMiss: '' }));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('parseProcessMiss / loadLessons', () => {
  test('reads class, why, lesson and applies-to', () => {
    const m = parseProcessMiss(bug({ id: 'x', title: 't' }));
    expect(m).toMatchObject({ class: 'assumption-unverified', appliesTo: ['kalshi', 'rate limit', 'candles'] });
    expect(m.lesson).toMatch(/per-endpoint cost header/);
  });

  test('a report with no Process miss yields none', () => {
    expect(parseProcessMiss(bug({ id: 'x', title: 't', processMiss: '' }))).toBeNull();
  });

  test('only confirmed reports with a lesson feed the ledger', () => {
    expect(loadLessons(root).map((l) => l.bugId).sort()).toEqual(['kalshi-candle-cost', 'polymarket-closed-time']);
  });

  test('a missing bugs dir is no lessons, not an error', () => {
    expect(loadLessons(fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-empty-')))).toEqual([]);
  });
});

describe('selectLessons / formatLessonsContext', () => {
  test('an Applies-to term in the task text selects the lesson', () => {
    expect(selectLessons(loadLessons(root), 'Throttle Kalshi candles').map((l) => l.bugId)).toEqual(['kalshi-candle-cost']);
  });

  test('an unrelated task selects nothing', () => {
    expect(selectLessons(loadLessons(root), 'Rename the settings sidebar')).toEqual([]);
    expect(formatLessonsContext(root, ['Rename the settings sidebar'])).toBeNull();
  });

  test('the block names the class, the rule and the source bug', () => {
    const text = formatLessonsContext(root, ['Add a Polymarket closes_at refresh']);
    expect(text).toMatch(/LESSONS FROM PAST BUGS/);
    expect(text).toContain('[precedent-ignored] Copy the Kalshi closed-time mapping');
    expect(text).toContain('docs/bugs/polymarket-closed-time.md');
  });

  test('lessonsLookup lists, searches and says when there are none', () => {
    expect(lessonsLookup(root, {})).toMatch(/kalshi-candle-cost/);
    expect(lessonsLookup(root, { query: 'polymarket' })).toMatch(/polymarket-closed-time/);
    expect(lessonsLookup(root, { query: 'nothing relevant zzz' })).toMatch(/No lesson matches/);
    expect(lessonsLookup(fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-none-')), {})).toMatch(/No lessons yet/);
  });

  test('summary counts lessons per class', () => {
    expect(summary(root)).toEqual({ 'assumption-unverified': 1, 'precedent-ignored': 1 });
  });
});

describe('bug-gate — bugStyle v2', () => {
  const codes = (md) => evaluateBug(md).substanceIssues.map((i) => i.code);

  test('a v2 report with a complete Process miss passes', () => {
    expect(codes(bug({ id: 'x', title: 't' }))).toEqual([]);
  });

  test('a v2 report without it is blocked', () => {
    expect(codes(bug({ id: 'x', title: 't', processMiss: '' }))).toEqual(['process-miss-missing']);
  });

  test('a bad class, a missing why and a one-word lesson are each reported', () => {
    expect(codes(bug({ id: 'x', title: 't', processMiss: miss({ cls: 'bad luck' }) }))).toEqual(['process-miss-bad-class']);
    expect(codes(bug({ id: 'x', title: 't', processMiss: miss({ why: 'oops' }) }))).toEqual(['process-miss-no-why']);
    expect(codes(bug({ id: 'x', title: 't', processMiss: miss({ lesson: 'be careful' }) }))).toContain('process-miss-lesson-short');
  });

  test('a legacy report is not held to it and gets an advisory', () => {
    const r = evaluateBug(bug({ id: 'x', title: 't', style: '', processMiss: '' }));
    expect(r.substanceIssues).toEqual([]);
    expect(r.advisory.map((a) => a.code)).toContain('bug-style-legacy');
  });
});

describe('spec context wiring', () => {
  test('buildSpecForTask appends the lessons for a related task', () => {
    const spec = buildSpecForTask(root, { frontmatter: { title: 'Throttle Kalshi candle requests' }, body: 'Candles are pulled hourly.' });
    expect(spec.lessonsInjected).toBe(true);
    expect(spec.text).toContain('LESSONS FROM PAST BUGS');
  });

  test('an unrelated task gets none', () => {
    expect(buildSpecForTask(root, { frontmatter: { title: 'Rename the sidebar' }, body: 'cosmetic' }).lessonsInjected).toBe(false);
  });
});
