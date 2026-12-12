// Design gate — governs the design-doc artifact (docs/design/<feature>.md), the
// missing link between the PRD (what/why) and the atomic ADRs (individual
// decisions). The design doc is where the DETAILED technical design lives — the
// full schema DDL, module boundaries, data flow — so it never gets compressed
// into a one-line ADR and lost.
//
// Two tiers, matching the PRD gate:
//   - ENFORCED (deterministic): every canonical section is present + non-empty,
//     no placeholder marker tokens, the design links at least one ADR
//     (DEC-NNNN) — a design with no recorded decisions is undocumented reasoning
//     — AND each section carries buildable substance: a concrete schema, concrete
//     interface signatures, failure paths in the data flow, a test strategy that
//     maps every PRD acceptance criterion (AC1..ACn), and linked ADRs that record
//     context/rationale/consequences/alternatives. The design doc is handed to
//     the implementer verbatim, so "a sessions table" is not a data model.
//   - ADVISORY: thin-but-passing sections and draft status, never blocking.

const { readFileSync, existsSync } = require('node:fs');
const { join, isAbsolute, dirname, resolve, sep } = require('node:path');
const { parsePrd, extractPrdAcceptanceCriteria, isPlaceholderLine } = require('./prd-gate'); // generic frontmatter + section parser
const { MARKER_TOKEN_RE } = require('./dor-gate');
const { hasDiagram, stripMermaid } = require('./mermaid');
const { parseTables } = require('./md-tables');
const { externalContractsRequired, externalContractIssues } = require('./external-contracts');
const { designInterviewIssues } = require('./design-interview');
const { priorArtIssues, priorArtOptedOut } = require('./prior-art');

// Canonical design-doc structure — single source of truth, shared with the
// template (docs/design/_template.md).
const REQUIRED_SECTIONS = [
  'Context',
  'Architecture',
  'Data model',
  'Interfaces',
  'Data flow',
  'Decisions',
  'Risks',
  'Test strategy',
];

// A required section is matched by INTENT, not exact heading text: each canonical
// section accepts common synonyms, and a heading satisfies it when it CONTAINS any
// alias (not just a prefix match). This is what lets "## Overview" satisfy Context
// and "## Datastore & physical schema" satisfy Data model — the gate checks that
// the substance is present, and does not force cosmetic rename-to-pass. Keep aliases
// specific enough not to cross-match a different section.
const SECTION_ALIASES = {
  'Context': ['context', 'overview', 'background', 'summary', 'problem'],
  'Architecture': ['architecture', 'system design', 'high-level design', 'solution design', 'components', 'approach'],
  'Data model': ['data model', 'datastore', 'data store', 'schema', 'persistence', 'storage'],
  'Interfaces': ['interface', 'api', 'contract', 'endpoint'],
  'Data flow': ['data flow', 'dataflow', 'sequence', 'pipeline', 'ingestion'],
  'Decisions': ['decision', 'adr', 'trade-off', 'tradeoff'],
  'Risks': ['risk', 'spike', 'open question', 'unknown'],
  'Test strategy': ['test strategy', 'testing', 'test plan', 'tests', 'validation', 'qa'],
  // Conditional (see IDENTIFIER_TRIGGER_RE): required only when the design introduces a generated key.
  'Identifier walkthrough': ['identifier walkthrough', 'identifier design', 'idempotency', 'key design', 'reference design'],
  // Conditional (see external-contracts.js): required when the design integrates a system it does not own.
  'External contracts': ['external contract', 'external api', 'third-party', 'third party', 'upstream contract', 'venue contract'],
  // v2 designs: how similar problems are already solved, by others and by us (see prior-art.js).
  'Prior art': ['prior art', 'precedent', 'similar solutions', 'related work'],
  // v2 designs: the operator's answers to the design questions (see design-interview.js).
  'Design interview': ['design interview', 'design questions', 'operator answers'],
};

const ADR_REF_RE = /\bDEC-\d{4}\b/g;

const MIN_SECTION_CHARS = 30;
const THIN_SECTION_CHARS = 120;
// Decisions is a list of DEC links — its substance lives in the ADRs themselves.
const LENGTH_EXEMPT = new Set(['Decisions']);

// Per-section substance rules: the deterministic evidence that a section is a
// concrete design and not a sentence about one.
const TABLE_ROW_RE = /^\s*\|.+\|\s*$/m;
const SUBSTANCE_RULES = {
  'Data model': {
    test: (c) => /```/.test(c) || /\bcreate\s+(table|index|type|view)\b/i.test(c) || TABLE_ROW_RE.test(c)
      || /\b(n\/a|not applicable|no persist\w*|stateless)\b/i.test(c),
    message: 'Data model has no concrete schema — give DDL, a schema code block or a field table (or state "N/A — no persisted state" with why)',
  },
  Interfaces: {
    test: (c) => /```/.test(c) || TABLE_ROW_RE.test(c) || /\b(GET|POST|PUT|PATCH|DELETE)\s+\//.test(c)
      || /\b[a-zA-Z_][\w.]*\s*\([^)]*\)/.test(c) || /(^|\s)--[a-z][\w-]*/m.test(c) || /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/.test(c),
    message: 'Interfaces names no concrete surface — give endpoint paths, function signatures, CLI flags, env vars or a contract table',
  },
  'Data flow': {
    test: (c) => /\b(fail\w*|error\w*|retr(?:y|ies|ied)|timeouts?|fallback|rollback|dead.?letter|backoff|abort\w*|idempoten\w*)/i.test(c),
    message: 'Data flow describes no failure path — state what happens on error/timeout/retry',
  },
};

// Diagrams the design must carry, per section (rendered by GitHub from ```mermaid).
const DIAGRAM_RULES = {
  Architecture: { kind: 'component', message: 'Architecture has no component diagram — add a ```mermaid flowchart of the components this design changes and how they connect' },
  'Data flow': { kind: 'sequence', message: 'Data flow has no sequence diagram — add a ```mermaid sequenceDiagram of the main flow, including its failure/retry path' },
  'Data model': {
    kind: 'er',
    exempt: (c) => /\b(n\/a|not applicable|no persist\w*|stateless)\b/i.test(c),
    message: 'Data model has no ER diagram — add a ```mermaid erDiagram of the entities and their relationships',
  },
};


// A design that generates an identifier or idempotency key (a client ref, a
// dedup key, a correlation id) must walk it end to end: who generates it, when,
// what each part of its format is for, what it is on every retry/crash path and
// what is still unverified. Without that, the format is a rule with no reason.
const IDENTIFIER_TRIGGER_RE = /\bidempotency[ _-]?keys?\b|\b\w+_ref\b|\bdedup(?:licat\w*)?[ _-]?keys?\b|\bcorrelation[ _-]?ids?\b/i;
const MIN_FORMAT_ROWS = 2;
const MIN_SCENARIO_ROWS = 3;

function identifierWalkthroughIssues(sections, markdown) {
  if (!IDENTIFIER_TRIGGER_RE.test(stripMermaid(markdown))) return [];
  const sec = findSection(sections, 'Identifier walkthrough');
  const section = 'Identifier walkthrough';
  if (!sec || !sec.hasContent) {
    return [{ code: 'identifier-walkthrough-missing', section, message: 'design generates an identifier/idempotency key but has no "Identifier walkthrough" section — say who generates it, when, why each part of its format exists, what it is on every retry/crash path, and what is unverified' }];
  }
  const issues = [];
  const tables = parseTables(sec.content);
  if (!/^\W*(?:[-*+]\s+)?(?:\*\*)?generated by(?:\*\*)?\s*:/im.test(sec.content)) issues.push({ code: 'identifier-no-generator', section, message: 'Identifier walkthrough has no "Generated by:" line naming the component that creates the identifier' });
  if (!/^\W*(?:[-*+]\s+)?(?:\*\*)?generated when(?:\*\*)?\s*:/im.test(sec.content)) issues.push({ code: 'identifier-no-timing', section, message: 'Identifier walkthrough has no "Generated when:" line saying at which step (and in which transaction) it is created' });
  if (!/^\W*(?:[-*+]\s+)?(?:\*\*)?verified(?:\*\*)?\s*:/im.test(sec.content)) issues.push({ code: 'identifier-no-verification', section, message: 'Identifier walkthrough has no "Verified:" line — state whether the consumer accepts this format (yes + source, or NO + the spike that settles it)' });
  const formatTable = tables.find((t) => /\b(why|reason)\b/i.test(t.header) && /\b(part|segment|element)\b/i.test(t.header));
  if (!formatTable || formatTable.rows.length < MIN_FORMAT_ROWS) {
    issues.push({ code: 'identifier-format-unexplained', section, message: `Identifier walkthrough needs a format table (columns Part | Why) with a reason for each part of the identifier (>= ${MIN_FORMAT_ROWS} rows)` });
  }
  const scenarioTable = tables.find((t) => /\bscenario\b/i.test(t.header) && /\b(ref|key|id|identifier)\b/i.test(t.header));
  if (!scenarioTable || scenarioTable.rows.length < MIN_SCENARIO_ROWS) {
    issues.push({ code: 'identifier-no-scenarios', section, message: `Identifier walkthrough needs a scenario table (Scenario | identifier used | outcome) covering retry and crash paths (>= ${MIN_SCENARIO_ROWS} rows)` });
  }
  return issues;
}

// Every ADR the Decisions section links must say, on the same line, why — a
// bare "DEC-0548 — order refs" tells the reader what was decided, not why.
const REASON_MARKER_RE = /\b(because|so that|so a|so the|to avoid|to prevent|to keep|to make|since|otherwise|in order to|why)\b/i;
const MIN_DECISION_LINE_REASON_CHARS = 30;
function decisionReasonIssues(sections) {
  const sec = findSection(sections, 'Decisions');
  if (!sec || !sec.hasContent) return [];
  const missing = [];
  for (const line of sec.content.split(/\r?\n/)) {
    const ids = line.match(ADR_REF_RE);
    if (!ids) continue;
    const reason = line.replace(/\[?DEC-\d{4}\]?(\([^)]*\))?/g, '').replace(/^\W+/, '');
    if (reason.length < MIN_DECISION_LINE_REASON_CHARS || !REASON_MARKER_RE.test(reason)) missing.push(ids[0]);
  }
  return missing.length
    ? [{ code: 'decision-no-reason', section: 'Decisions', message: `Decisions lists ${[...new Set(missing)].join(', ')} without a reason — each line must say why it was decided (because/so that/to avoid …), not only what` }]
    : [];
}

// External-contract evidence and the operator's design interview (v2 designs).
// Contracts are required when the design integrates a system it does not own;
// the interview is always required, and adds the "assumed outside behaviour" question
// for integrations.
function evidenceIssues(sections, external, { pathExists, precedent = true } = {}) {
  const issues = [];
  const advisory = [];
  const priorArt = findSection(sections, 'Prior art');
  if (precedent && (!priorArt || !priorArt.hasContent)) {
    issues.push({ code: 'prior-art-missing', section: 'Prior art', message: 'design has no "Prior art" section — study how others and our own sibling implementations already solve this (precedent table: what we take, what we reject and why, evidence) before choosing a way. Set `priorArt: none` in the frontmatter only when the change introduces no new approach' });
  } else if (priorArt && priorArt.hasContent) {
    issues.push(...priorArtIssues(priorArt.content, { pathExists }));
  }
  const contracts = findSection(sections, 'External contracts');
  if (external && (!contracts || !contracts.hasContent)) {
    issues.push({ code: 'external-contracts-missing', section: 'External contracts', message: 'design integrates a system it does not own but has no "External contracts" section — one table row per external call (auth, rate limit / cost, pagination, nullable fields, errors, Verified with date and evidence). Set `externalContracts: none` in the frontmatter only when nothing external is called' });
  } else if (contracts && contracts.hasContent) {
    const res = externalContractIssues(contracts.content);
    issues.push(...res.issues);
    advisory.push(...res.advisory);
  }
  const interview = findSection(sections, 'Design interview');
  if (!interview || !interview.hasContent) {
    issues.push({ code: 'design-interview-missing', section: 'Design interview', message: 'design has no "Design interview" section — ask the operator why this is being built, which alternatives lost, what a failure costs (and which outside behaviour is assumed) and record the answers' });
  } else {
    issues.push(...designInterviewIssues(interview.content, { external, precedent }));
  }
  return { issues, advisory };
}

// Accepts "AC1", "AC-1", "AC #1", "AC 1".
function referencesAc(content, n) {
  return new RegExp(`\\bAC[\\s#-]*${n}\\b`, 'i').test(content);
}

function aliasesFor(name) {
  return SECTION_ALIASES[name] || [name.toLowerCase()];
}

function headingMatchesSection(heading, name) {
  const h = String(heading || '').toLowerCase();
  return aliasesFor(name).some((a) => h.includes(a));
}

// Sections that have their own dedicated gate never satisfy another section by alias
// ("External contracts" contains "contract", an alias of Interfaces).
const DEDICATED_SECTIONS = ['Identifier walkthrough', 'External contracts', 'Design interview', 'Prior art'];

function findSection(sections, name) {
  const dedicated = (heading) => DEDICATED_SECTIONS.some((d) => d !== name && headingMatchesSection(heading, d));
  return sections.find((s) => headingMatchesSection(s.heading, name) && (DEDICATED_SECTIONS.includes(name) || !dedicated(s.heading)));
}

// Pure. Optional cross-artifact inputs (supplied by evaluateDesignFile):
//   prdAcceptanceCriteria — the PRD's ACs; the test strategy must map each one.
//   decisions — { 'DEC-0001': decision | null } for every linked id; each must
//     exist and pass evaluateAdrQuality.
//   architecture — the repo's architecture-overview evaluation; when present it
//     must be valid, the design must reference it, and the design must name the
//     components it touches (or declare a new component). Every declared
//     `New component: <name>` must be listed in the overview and have its own
//     component doc (docs/architecture/components/<slug>.md) — the design
//     creates the feature's architecture doc, not only a line in the overview.
//   featureArchitecture — this feature's cross-service architecture
//     (docs/architecture/features/<feature>.md) as evaluated by the architecture
//     root: { path, exists, valid, reasons, components }. It must exist and be
//     valid, and the design's Architecture may change only the components it
//     lists — the feature doc is the high-level contract, the design the detail.
// Omitted inputs skip their check (the pure gate stays usable on a lone doc).
// The names declared with `New component: <name>` (bold/backticks stripped).
function declaredNewComponents(markdown) {
  return [...new Set([...String(markdown).matchAll(/\bnew component:\s*([^\n.,;()]+)/gi)]
    .map((m) => m[1].replace(/[*`_]/g, '').trim())
    .filter((n) => n && !n.startsWith('<')))];
}

// True when the text names the component as a whole word.
function namesComponent(text, name) {
  return new RegExp(`(^|[^A-Za-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i').test(text);
}

// The design against its feature architecture: the doc exists and is valid, and
// every overview component the Architecture section names is one the feature lists.
function featureArchitectureIssues(sections, architecture, feature) {
  if (!feature.exists) {
    return [{ code: 'no-feature-architecture', section: 'Architecture', path: feature.path, message: `no feature architecture — write ${feature.path} from docs/architecture/features/_template.md (every component the feature touches, the end-to-end interactions, contracts, data ownership) before the detailed design` }];
  }
  if (!feature.valid) {
    return [{ code: 'feature-architecture-invalid', section: 'Architecture', message: `feature architecture ${feature.path} is incomplete (${feature.reasons.join('; ')})` }];
  }
  const arch = findSection(sections, 'Architecture');
  const text = arch ? arch.content : '';
  const listed = new Set((feature.components || []).map((c) => c.toLowerCase()));
  const outside = (architecture.components || [])
    .filter((c) => !listed.has(c.toLowerCase()) && namesComponent(text, c));
  return outside.length
    ? [{ code: 'component-not-in-feature-architecture', section: 'Architecture', message: `the design changes ${outside.join(', ')}, which ${feature.path} does not list — add it to the feature architecture (components, interactions, contracts) or keep the design inside the feature's components` }]
    : [];
}

function evaluateDesign(markdown, { path = '<design>', prdAcceptanceCriteria, decisions, architecture, featureArchitecture, pathExists } = {}) {
  const { frontmatter, sections } = parsePrd(markdown);
  const status = (frontmatter.status || '').toString().toLowerCase();

  const missingSections = [];
  const emptySections = [];
  for (const name of REQUIRED_SECTIONS) {
    const sec = findSection(sections, name);
    if (!sec) missingSections.push(name);
    else if (!sec.hasContent) emptySections.push(name);
  }

  // Collect ALL marker tokens (MARKER_TOKEN_RE is non-global), deduped.
  const markers = [...new Set([...markdown.matchAll(new RegExp(MARKER_TOKEN_RE.source, 'g'))].map((m) => m[1]))];

  // The Decisions section (or frontmatter.relatedAdrs) must link ≥1 ADR.
  const adrLinks = Array.from(new Set((markdown.match(ADR_REF_RE) || [])
    .concat(Array.isArray(frontmatter.relatedAdrs) ? frontmatter.relatedAdrs : [])));

  const substanceIssues = [];
  for (const name of REQUIRED_SECTIONS) {
    const sec = findSection(sections, name);
    if (!sec || !sec.hasContent) continue;
    if (!LENGTH_EXEMPT.has(name) && sec.content.length < MIN_SECTION_CHARS) {
      substanceIssues.push({ code: 'section-too-short', section: name, message: `"${sec.heading}" has ${sec.content.length} chars (< ${MIN_SECTION_CHARS})` });
    }
    const rule = SUBSTANCE_RULES[name];
    if (rule && !rule.test(stripMermaid(sec.content))) substanceIssues.push({ code: 'section-not-concrete', section: name, message: rule.message });
    const diagram = DIAGRAM_RULES[name];
    if (diagram && !(diagram.exempt && diagram.exempt(sec.content)) && !hasDiagram(sec.content, diagram.kind)) {
      substanceIssues.push({ code: 'missing-diagram', section: name, message: diagram.message });
    }
  }

  // New designs only: `designStyle: v2` (scaffolded by the template) opts in; older designs keep passing.
  const advisoryExtra = [];
  if (String(frontmatter.designStyle || '').toLowerCase() === 'v2') {
    const external = externalContractsRequired(frontmatter, stripMermaid(markdown));
    const evidence = evidenceIssues(sections, external, { pathExists, precedent: !priorArtOptedOut(frontmatter) });
    substanceIssues.push(...identifierWalkthroughIssues(sections, markdown), ...decisionReasonIssues(sections), ...evidence.issues);
    advisoryExtra.push(...evidence.advisory);
  } else {
    advisoryExtra.push({ code: 'design-style-legacy', message: 'design does not set designStyle: v2 — its identifier walkthrough, per-decision reasons, external-contract evidence and design interview are not checked' });
  }

  const testSec = findSection(sections, 'Test strategy');
  const unmappedAcs = [];
  if (testSec && testSec.hasContent && Array.isArray(prdAcceptanceCriteria)) {
    // Placeholder lines (e.g. a migration skeleton "<AC3 — …>") map nothing.
    const mapped = testSec.content.split(/\r?\n/).filter((l) => !isPlaceholderLine(l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))).join('\n');
    prdAcceptanceCriteria.forEach((ac, i) => { if (!referencesAc(mapped, i + 1)) unmappedAcs.push(`AC${i + 1}`); });
    if (unmappedAcs.length) {
      substanceIssues.push({ code: 'acs-not-mapped', section: 'Test strategy', message: `Test strategy does not map PRD acceptance criteria ${unmappedAcs.join(', ')} — name each (AC1..AC${prdAcceptanceCriteria.length}) with the test layer that proves it` });
    }
  }

  const adrIssues = [];
  if (decisions) {
    const { evaluateAdrQuality } = require('./decisions');
    for (const id of adrLinks) {
      const d = decisions[id];
      if (!d) adrIssues.push(`${id}: linked but not recorded in .ai-sdlc/_decisions/`);
      else adrIssues.push(...evaluateAdrQuality(d).issues);
    }
    if (adrIssues.length) substanceIssues.push({ code: 'adr-incomplete', section: 'Decisions', message: `linked ADRs are incomplete: ${adrIssues.join('; ')}` });
  }

  let greenfield = null;
  if (architecture && architecture.scaffold) {
    // Greenfield: no architecture exists yet — this design establishes it.
    greenfield = { code: 'architecture-greenfield', message: `${architecture.path} is still the empty scaffold — write it from this design (components, contracts, data ownership, invariants) in the same change` };
  } else if (architecture) {
    // This feature's own doc is reported once, below — not again as an overview failure.
    const ownDoc = featureArchitecture && featureArchitecture.path ? `${featureArchitecture.path}:` : null;
    const otherReasons = (architecture.reasons || []).filter((r) => !(ownDoc && r.startsWith(ownDoc)));
    if (!architecture.valid && otherReasons.length) {
      substanceIssues.push({ code: 'architecture-invalid', section: null, message: `architecture overview ${architecture.path} is incomplete (${otherReasons.join('; ')}) — fix it before designs can pass` });
    }
    const referenced = frontmatter.architecture || markdown.includes(architecture.path);
    if (!referenced) {
      substanceIssues.push({ code: 'architecture-not-referenced', section: null, message: `design does not reference the architecture overview — set frontmatter architecture: ${architecture.path}` });
    }
    const named = (architecture.components || []).filter((c) => namesComponent(markdown, c));
    if (architecture.components && architecture.components.length && !named.length && !/\bnew component\b/i.test(markdown)) {
      substanceIssues.push({ code: 'no-component-named', section: 'Architecture', message: `design names none of the architecture's components (${architecture.components.join(', ')}) — say which it changes and how they connect, or declare "New component: <name>" and add it to ${architecture.path}` });
    }
    const listed = new Map((architecture.components || []).map((c) => [c.toLowerCase(), c]));
    const docs = new Map((architecture.componentDocs || []).map((d) => [d.name.toLowerCase(), d]));
    for (const name of declaredNewComponents(markdown)) {
      if (!listed.has(name.toLowerCase())) {
        substanceIssues.push({ code: 'new-component-not-in-overview', section: 'Architecture', message: `New component "${name}" is not listed in ${architecture.path} — add it (code paths, responsibility, contracts) in the same change` });
        continue;
      }
      const doc = docs.get(name.toLowerCase());
      if (doc && !doc.valid) {
        substanceIssues.push({ code: 'new-component-doc', section: 'Architecture', message: doc.exists ? `New component "${name}": its doc ${doc.path} is incomplete (${doc.reasons.join('; ')})` : `New component "${name}" has no component doc — write ${doc.path} from docs/architecture/components/_template.md in the same change` });
      }
    }
    if (featureArchitecture) substanceIssues.push(...featureArchitectureIssues(sections, architecture, featureArchitecture));
  }

  const structureValid = missingSections.length === 0 && emptySections.length === 0 && markers.length === 0;
  const hasAdrLinks = adrLinks.length > 0;
  const substanceValid = substanceIssues.length === 0;
  const valid = structureValid && hasAdrLinks && substanceValid;

  const advisory = [...advisoryExtra, ...(greenfield ? [greenfield] : [])];
  if (status !== 'approved') advisory.push({ code: 'not-approved', message: `design status is "${status || 'unset'}" — a human should review + set status: approved` });
  for (const name of REQUIRED_SECTIONS) {
    const sec = findSection(sections, name);
    if (!sec || !sec.hasContent || LENGTH_EXEMPT.has(name)) continue;
    if (sec.content.length >= MIN_SECTION_CHARS && sec.content.length < THIN_SECTION_CHARS) {
      advisory.push({ code: 'thin-section', message: `Section "${sec.heading}" is thin (${sec.content.length} chars)` });
    }
  }

  const reasons = [];
  if (missingSections.length) reasons.push(`missing sections: ${missingSections.join(', ')}`);
  if (emptySections.length) reasons.push(`empty sections: ${emptySections.join(', ')}`);
  if (markers.length) reasons.push(`placeholder marker token(s) present: ${markers.join(', ')}`);
  if (!hasAdrLinks) reasons.push('design links no ADRs (DEC-NNNN) — record the atomic decisions and link them');
  for (const i of substanceIssues) reasons.push(i.message);

  return { path, status, valid, structureValid, substanceValid, hasAdrLinks, adrLinks, missingSections, emptySections, markers, substanceIssues, unmappedAcs, adrIssues, advisory, reasons };
}

// Resolve a repo-relative path and refuse anything that escapes the root.
function resolveInside(root, rel) {
  const base = resolve(root);
  const full = isAbsolute(rel) ? resolve(rel) : resolve(base, rel);
  return full === base || full.startsWith(base + sep) ? full : null;
}

// The PRD this design implements: the explicit prdPath, else frontmatter
// relatedPrd, else docs/prd/<feature>.md beside it.
function resolvePrdPath(root, frontmatter, prdPath) {
  const candidates = [prdPath, frontmatter.relatedPrd];
  const feature = frontmatter.feature || frontmatter.featureId;
  if (feature) candidates.push(join('docs', 'prd', `${feature}.md`));
  for (const c of candidates) {
    if (!c || typeof c !== 'string') continue;
    const full = resolveInside(root, c);
    if (full && existsSync(full)) return full;
  }
  return null;
}

// The feature's doc as the architecture root evaluated it, or a not-found entry.
function featureArchitectureFor(architecture, frontmatter, designPath, overviewPath) {
  const { featureArchitecturePath, isSafeFeature } = require('./feature-architecture');
  const feature = String(frontmatter.feature || frontmatter.featureId || designPath.replace(/^.*[\\/]/, '').replace(/\.md$/, ''));
  if (!isSafeFeature(feature)) return undefined;
  const found = (architecture.featureDocs || []).find((d) => d.feature === feature);
  return found || { feature, path: featureArchitecturePath(overviewPath, feature), exists: false, valid: false, reasons: [], components: [] };
}

// Evaluate a design doc with its cross-artifact checks: the PRD's ACs (mapped
// by the test strategy) and the linked ADRs from <root>/.ai-sdlc/_decisions.
// root defaults to the repo containing docs/design/ (two levels up).
function evaluateDesignFile(designPath, { root, prdPath } = {}) {
  const markdown = readFileSync(designPath, 'utf8');
  const projectRoot = root || resolve(dirname(designPath), '..', '..');
  const { frontmatter } = parsePrd(markdown);
  const prdFull = resolvePrdPath(projectRoot, frontmatter, prdPath);
  const prdAcceptanceCriteria = prdFull ? extractPrdAcceptanceCriteria(readFileSync(prdFull, 'utf8')) : undefined;

  const { loadDecision } = require('./decisions');
  const decisions = {};
  const linked = new Set([...(markdown.match(ADR_REF_RE) || []), ...(Array.isArray(frontmatter.relatedAdrs) ? frontmatter.relatedAdrs : [])]);
  for (const id of linked) {
    try {
      decisions[id] = loadDecision(projectRoot, id);
    } catch {
      decisions[id] = null;
    }
  }
  const { evaluateArchitectureRoot, ARCHITECTURE_PATH } = require('./architecture-context');
  const architecture = evaluateArchitectureRoot(projectRoot) || undefined;
  const featureArchitecture = architecture && !architecture.scaffold ? featureArchitectureFor(architecture, frontmatter, designPath, ARCHITECTURE_PATH) : undefined;
  const pathExists = (rel) => { const full = resolveInside(projectRoot, rel); return !!full && existsSync(full); };
  return evaluateDesign(markdown, { path: designPath, prdAcceptanceCriteria, decisions, architecture, featureArchitecture, pathExists });
}

module.exports = { evaluateDesign, evaluateDesignFile, evidenceIssues, identifierWalkthroughIssues, decisionReasonIssues, IDENTIFIER_TRIGGER_RE, declaredNewComponents, findSection, resolveInside, REQUIRED_SECTIONS, SECTION_ALIASES, SUBSTANCE_RULES, headingMatchesSection };

// CLI: node decision-engine/design-gate.js docs/design/<slug>.md
if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('usage: design-gate <path-to-design.md>');
    process.exit(1);
  }
  try {
    const res = evaluateDesignFile(target, { root: process.cwd() });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.valid ? 0 : 2);
  } catch (err) {
    console.error(`design-gate failed: ${err.message}`);
    process.exit(1);
  }
}
