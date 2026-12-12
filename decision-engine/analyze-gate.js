// Analyze gate — cross-artifact consistency audit before implementation.
// Runs once, at the /ai-sdlc:execute seam (after plan, before implement). This
// is the gap the review team cannot cover: review inspects the *code* AFTER it
// is written; analyze checks that the PRD, the task, and the plan agree BEFORE a
// line is written. A BEFORE-action gate (R7-aligned).
//
// Two tiers, matching the DoR/PRD gate pattern:
//   - ENFORCED (deterministic): objective linkage/coverage invariants that must
//     hold — the task links an approved PRD, both PRD and task specify
//     acceptance criteria, and (when a plan is supplied) the plan actually
//     touches the task's declared surfaces.
//   - ADVISORY (agent): the semantic consistency check — does the plan implement
//     every PRD criterion, any contradictions, orphan steps, scope creep vs the
//     PRD non-goals — is the analyze agent's job (orchestrated by the command).

const { parsePrd, evaluatePrd, extractPrdAcceptanceCriteria } = require('./prd-gate');
const { contractTable, classifyEvidence } = require('./external-contracts');
const { columnIndex } = require('./md-tables');
const { PLACEHOLDER_RE, AGENT_ANSWERER_RE } = require('./interview-gate');
const { internalPrecedents } = require('./prior-art');

const AC_ITEM_RE = /^\s*[-*]\s*\[( |x|X)\]\s*/;

function findSection(sections, name) {
  const needle = name.toLowerCase();
  return sections.find((s) => s.heading.toLowerCase().startsWith(needle));
}

function countAcs(prdMarkdown) {
  const { sections } = parsePrd(prdMarkdown);
  const ac = findSection(sections, 'Acceptance criteria');
  if (!ac) return 0;
  return ac.content.split(/\r?\n/).filter((l) => AC_ITEM_RE.test(l)).length;
}

// The HOW checks on the plan. They apply when the task's design is `designStyle: v2`
// (a legacy design gets an advisory): the plan must say how each acceptance criterion
// is delivered, how each external call from the design's External contracts table is
// handled, and carry the operator's confirmation of every call the design only
// provisionally knows (a spike, not a probe).
const AC_REF = (n) => new RegExp(`\\bAC[\\s#-]*${n}\\b`, 'i');
const CONFIRMATIONS_HEADING_RE = /^#{2,}\s*(operator confirmations?)\s*$/im;

// The significant token of a call cell: the URL path or the last identifier, lower-cased.
function callKey(cell) {
  const text = String(cell || '').replace(/[`*]/g, '');
  const path = text.match(/\/[\w{}:./-]+/);
  const key = (path ? path[0] : (text.match(/[A-Za-z_][\w.-]{3,}/g) || []).pop() || '').toLowerCase();
  return key.replace(/\/$/, '');
}

function designContractCalls(designMarkdown) {
  const { sections } = parsePrd(designMarkdown);
  const sec = sections.find((x) => /external (contract|api)|third[- ]party|upstream contract|venue contract/i.test(x.heading));
  const table = sec && sec.hasContent ? contractTable(sec.content) : null;
  if (!table) return [];
  const call = columnIndex(table, /\b(call|endpoint|operation|api)\b/i);
  const verified = columnIndex(table, /\bverif|\bevidence\b/i);
  return table.cells.map((row) => ({ name: row[call] || '', key: callKey(row[call]), state: classifyEvidence(row[verified]) })).filter((c) => c.key);
}

function confirmationsSection(planText) {
  const m = CONFIRMATIONS_HEADING_RE.exec(planText);
  if (!m) return '';
  const rest = planText.slice(m.index + m[0].length);
  const next = rest.search(/^#{2,}\s/m);
  return next === -1 ? rest : rest.slice(0, next);
}

// Plan-vs-design checks: [{ name, ok, finding }] and advisories.
function planHowChecks({ planText, designMarkdown, prdMarkdown }) {
  const checks = [];
  const advisory = [];
  const { frontmatter } = parsePrd(designMarkdown);
  if (String(frontmatter.designStyle || '').toLowerCase() !== 'v2') {
    advisory.push({ code: 'plan-checks-legacy', message: 'design does not set designStyle: v2 — the plan is not checked for AC mapping, external-call handling or operator confirmations' });
    return { checks, advisory };
  }
  const acs = prdMarkdown ? extractPrdAcceptanceCriteria(prdMarkdown) : [];
  const unmapped = acs.map((_, i) => i + 1).filter((n) => !AC_REF(n).test(planText));
  if (acs.length) {
    checks.push({ name: 'plan-maps-acs', ok: unmapped.length === 0, finding: unmapped.length ? `plan does not say how AC${unmapped.join(', AC')} is delivered — name each AC (AC1..AC${acs.length}) against the step that delivers it` : `plan maps all ${acs.length} AC(s)` });
  }
  const calls = designContractCalls(designMarkdown);
  const lower = planText.toLowerCase();
  const unhandled = calls.filter((c) => !lower.includes(c.key));
  if (calls.length) {
    checks.push({ name: 'plan-handles-external-calls', ok: unhandled.length === 0, finding: unhandled.length ? `plan never mentions external call(s) ${unhandled.map((c) => `"${c.name}"`).join(', ')} from the design's External contracts — say how rate limit/cost, nulls and errors are handled` : `plan names all ${calls.length} external call(s)` });
  }
  // The sibling implementations the design points at: the plan says how it follows or departs from each.
  const priorArt = parsePrd(designMarkdown).sections.find((x) => /prior art|precedent|similar solutions|related work/i.test(x.heading));
  const precedents = priorArt && priorArt.hasContent ? internalPrecedents(priorArt.content) : [];
  if (precedents.length) {
    const unnamed = precedents.filter((p) => !lower.includes(p.path.toLowerCase()) && !lower.includes(p.path.replace(/^.*\//, '').toLowerCase()));
    checks.push({ name: 'plan-follows-precedent', ok: unnamed.length === 0, finding: unnamed.length ? `plan never mentions the internal precedent(s) ${unnamed.map((p) => p.path).join(', ')} from the design's Prior art — say which part it follows and where it departs, and why` : `plan names all ${precedents.length} internal precedent(s)` });
  }
  const provisional = calls.filter((c) => c.state !== 'verified');
  if (provisional.length) {
    const section = confirmationsSection(planText).toLowerCase();
    const rows = section.split(/\r?\n/).filter((l) => /^\s*\|.+\|\s*$/.test(l)).map((l) => l.split('|').slice(1, -1).map((x) => x.trim()));
    const confirmed = provisional.filter((c) => rows.some((r) => r[0].includes(c.key) && r[1] && !PLACEHOLDER_RE.test(r[1]) && r[2] && !PLACEHOLDER_RE.test(r[2]) && !AGENT_ANSWERER_RE.test(r[2])));
    const missing = provisional.filter((c) => !confirmed.includes(c));
    checks.push({ name: 'plan-confirms-provisional-contracts', ok: missing.length === 0, finding: missing.length ? `the operator has not confirmed ${missing.map((c) => `"${c.name}"`).join(', ')} (rests on a spike or is unverified) — ask them and record an "Operator confirmations" table row (Call | Confirmation | Confirmed by | Date) before implementing` : `operator confirmed ${provisional.length} provisional call(s)` });
  }
  return { checks, advisory };
}

// Evaluate consistency across PRD + task (+ optional plan text). Pure.
//   prdMarkdown : the PRD file contents (or '' if none)
//   task        : parsed task { frontmatter, acceptanceCriteria } (backlog-task shape)
//   planText    : the plan's text, when available at the execute seam ('' skips
//                 the surface-in-plan check)
//   designMarkdown : the task's design doc, when one exists; with a plan and a
//                 designStyle v2 design the HOW checks (planHowChecks) run
function evaluateConsistency({ prdMarkdown = '', task = {}, planText = '', designMarkdown = '' } = {}) {
  const fm = task.frontmatter || {};
  const taskAcs = (task.acceptanceCriteria || []).length;
  const checks = [];
  const advisory = [];

  // 1 — task links a PRD via specRef.
  const prdLinked = !!(fm.specRef && fm.specRef.artifactPath);
  checks.push({ name: 'prd-linked', ok: prdLinked, finding: prdLinked ? `linked ${fm.specRef.artifactPath}` : 'task has no specRef → no PRD to check against' });

  // 2 — the linked PRD is structurally valid + approved (reuses the PRD gate).
  let prdAcs = 0;
  if (prdLinked && prdMarkdown) {
    const prd = evaluatePrd(prdMarkdown, { path: fm.specRef.artifactPath });
    checks.push({ name: 'prd-valid', ok: prd.valid, finding: prd.valid ? 'PRD structurally valid + approved' : `PRD not ready: ${prd.reasons.join('; ')}` });
    prdAcs = countAcs(prdMarkdown);
  }

  // 3 — both artifacts specify acceptance criteria.
  checks.push({ name: 'task-has-ac', ok: taskAcs > 0, finding: taskAcs > 0 ? `${taskAcs} task AC(s)` : 'task has no acceptance criteria' });
  if (prdLinked && prdMarkdown) {
    checks.push({ name: 'prd-has-ac', ok: prdAcs > 0, finding: prdAcs > 0 ? `${prdAcs} PRD AC(s)` : 'PRD has no acceptance criteria' });
    // AC coverage is advisory: fewer task ACs than PRD ACs *may* mean an
    // uncovered criterion. Blocking on a count would be a false-precision gate.
    if (taskAcs < prdAcs) {
      advisory.push({ code: 'ac-coverage-gap', message: `task has ${taskAcs} AC(s) but PRD has ${prdAcs} — verify every PRD criterion is covered` });
    }
  }

  // 4 — the plan actually touches the task's declared surfaces (only when a plan
  // is supplied). A plan that ignores the referenced files is a red flag.
  const refs = (fm.references || []).filter((r) => typeof r === 'string' && (r.includes('/') || /\.\w+$/.test(r)));
  if (planText && refs.length) {
    const touched = refs.filter((r) => planText.includes(r) || planText.includes(r.replace(/^.*\//, '')));
    const ok = touched.length > 0;
    checks.push({ name: 'plan-touches-surfaces', ok, finding: ok ? `plan references ${touched.length}/${refs.length} surface(s)` : 'plan does not mention any of the task\'s referenced surfaces' });
  }

  // 5 — the plan says HOW: each AC, each external call, and the operator's confirmation of provisional ones.
  if (planText && designMarkdown) {
    const how = planHowChecks({ planText, designMarkdown, prdMarkdown });
    checks.push(...how.checks);
    advisory.push(...how.advisory);
  }

  const failed = checks.filter((c) => !c.ok);
  const consistent = failed.length === 0;
  const reasons = failed.map((c) => `${c.name}: ${c.finding}`);

  return { consistent, checks, coverage: { prdAcs, taskAcs, covered: prdAcs === 0 || taskAcs >= prdAcs }, advisory, reasons };
}

module.exports = { evaluateConsistency, planHowChecks, designContractCalls, callKey };

// CLI: node decision-engine/analyze-gate.js <task-file> [plan-file]
if (require.main === module) {
  const taskFile = process.argv[2];
  const planFile = process.argv[3];
  if (!taskFile) {
    console.error('usage: analyze-gate <task-file.md> [plan-file]');
    process.exit(1);
  }
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const { loadTaskFile } = require('./backlog-task');
    const task = loadTaskFile(taskFile);
    const prdPath = task.frontmatter && task.frontmatter.specRef && task.frontmatter.specRef.artifactPath;
    const prdMarkdown = prdPath && fs.existsSync(prdPath) ? fs.readFileSync(prdPath, 'utf8') : '';
    const planText = planFile && fs.existsSync(planFile) ? fs.readFileSync(planFile, 'utf8') : '';
    const { designPath } = require('./spec-context').resolveSpecPaths(process.cwd(), task);
    const designMarkdown = designPath ? fs.readFileSync(designPath, 'utf8') : '';
    const res = evaluateConsistency({ prdMarkdown, task, planText, designMarkdown });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.consistent ? 0 : 2);
  } catch (err) {
    console.error(`analyze-gate failed: ${err.message}`);
    process.exit(1);
  }
}
