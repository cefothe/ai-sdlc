const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { evaluateDesign, evaluateDesignFile, declaredNewComponents, REQUIRED_SECTIONS, headingMatchesSection } = require(path.join(ROOT, 'decision-engine', 'design-gate.js'));
const dec = require(path.join(ROOT, 'decision-engine', 'decisions.js'));

function design({ omit = [], empty = [], adrs = 'DEC-0001', status = 'approved', extra = '' } = {}) {
  const bodies = {
    Context: 'Ingest imot.bg listings; see docs/prd/property-ingestion-imot.md.',
    Architecture: 'discovery → fetch → normalize → validate → upsert → report.\n```mermaid\nflowchart LR\n  Fetch --> Normalize --> Upsert\n```',
    'Data model': 'CREATE TABLE properties (id BIGSERIAL PRIMARY KEY, source TEXT, source_listing_id TEXT, UNIQUE(source, source_listing_id));\n```mermaid\nerDiagram\n  SOURCE ||--o{ PROPERTY : lists\n```',
    Interfaces: 'FIRECRAWL_API_URL, DATABASE_URL; CLI: npm run ingest.',
    'Data flow': 'Paginate search, scrape each listing, normalize, upsert, write run report. A failed fetch retries 3x with backoff, then is logged and skipped.\n```mermaid\nsequenceDiagram\n  Ingester->>Venue: GET page\n  Venue-->>Ingester: 503\n  Ingester->>Venue: retry with backoff\n```',
    Decisions: `- ${adrs} — listing identity is the natural key, because listings are re-fetched daily and must upsert idempotently.`,
    Risks: 'imot.bg may render client-side; spike before compose.',
    'Test strategy': 'Unit: normalize/identity. Integration: upsert vs Postgres. Smoke: coverage.\n- AC1 — integration: upsert is idempotent\n- AC2 — unit: invalid listing rejected',
  };
  const lines = ['---', `status: ${status}`, 'feature: sso', '---', '', '# Design: Ingestion', ''];
  for (const name of REQUIRED_SECTIONS) {
    if (omit.includes(name)) continue;
    lines.push(`## ${name}`);
    lines.push(empty.includes(name) ? '<placeholder>' : bodies[name]);
    lines.push('');
  }
  if (extra) lines.push(extra);
  return lines.join('\n');
}

describe('evaluateDesign — enforced tier', () => {
  test('a complete design that links an ADR is valid', () => {
    const r = evaluateDesign(design());
    expect(r.valid).toBe(true);
    expect(r.structureValid).toBe(true);
    expect(r.adrLinks).toContain('DEC-0001');
  });

  test('a design linking no ADR is invalid', () => {
    const r = evaluateDesign(design({ adrs: 'none here' }));
    expect(r.hasAdrLinks).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/links no ADRs/);
  });

  test('a missing required section is invalid', () => {
    const r = evaluateDesign(design({ omit: ['Data model'] }));
    expect(r.missingSections).toContain('Data model');
    expect(r.valid).toBe(false);
  });

  test('an empty (placeholder) section is invalid', () => {
    const r = evaluateDesign(design({ empty: ['Data flow'] }));
    expect(r.emptySections).toContain('Data flow');
    expect(r.valid).toBe(false);
  });

  test('a placeholder marker token is invalid', () => {
    const r = evaluateDesign(design({ extra: '## Notes\nTODO decide indexes' }));
    expect(r.markers.length).toBeGreaterThan(0);
    expect(r.valid).toBe(false);
  });
});

describe('evaluateDesign — section synonyms (no cosmetic rename-to-pass)', () => {
  // A design doc using natural synonym headings must pass — the gate checks the
  // substance is present, not the exact heading text.
  function synonymDoc() {
    return [
      '---', 'status: approved', 'feature: pmdm', '---', '', '# Design: Data Mirror', '',
      '## Overview', 'A Go service mirrors venue markets into Postgres. See the PRD.', '',
      '## Architecture', 'Poller + read API; anti-corruption adapters per venue.', '```mermaid', 'flowchart LR', '  Poller --> DB', '```', '',
      '## Datastore & physical schema', 'PostgreSQL 16, schema pmdm.', '```sql', 'CREATE TABLE pmdm.market (id TEXT PRIMARY KEY, price NUMERIC);', '```', '```mermaid', 'erDiagram', '  VENUE ||--o{ MARKET : lists', '```', '',
      '## API surface', 'REST read API: GET /markets/{id}; env DATABASE_URL_RO.', '',
      '## Ingestion & data flow', 'fetch → normalize → validate → upsert → report; a venue error aborts that venue only.', '```mermaid', 'sequenceDiagram', '  Poller->>Venue: fetch', '  Venue-->>Poller: error', '```', '',
      '## Key decisions', '- DEC-0003 — datastore is Postgres, because the mirror needs relational joins and transactional upserts.', '- DEC-0005 — price unit is probability, so that venues quoting cents and decimals compare directly.', '',
      '## Risks & spikes', 'Kalshi liquidity field removed — spike before build.', '',
      '## Testing strategy', 'Unit normalize; integration upsert vs Postgres; smoke.', '',
    ].join('\n');
  }

  test('"Overview" satisfies Context and "Datastore & physical schema" satisfies Data model', () => {
    const r = evaluateDesign(synonymDoc());
    expect(r.missingSections).toEqual([]);
    expect(r.structureValid).toBe(true);
    expect(r.valid).toBe(true);
  });

  test('headingMatchesSection maps synonyms to their canonical section', () => {
    expect(headingMatchesSection('Overview', 'Context')).toBe(true);
    expect(headingMatchesSection('Datastore & physical schema', 'Data model')).toBe(true);
    expect(headingMatchesSection('Ingestion & data flow', 'Data flow')).toBe(true);
    expect(headingMatchesSection('Testing strategy', 'Test strategy')).toBe(true);
    // and does not match an unrelated section
    expect(headingMatchesSection('Overview', 'Risks')).toBe(false);
  });
});

describe('evaluateDesign — enforced substance', () => {
  const codes = (r) => r.substanceIssues.map((i) => `${i.code}:${i.section}`);

  test('a prose-only data model (no DDL / schema block / field table) is invalid', () => {
    const md = design().replace(/CREATE TABLE properties[^\n]*/, 'A properties table keyed by source and listing id.');
    const r = evaluateDesign(md);
    expect(codes(r)).toContain('section-not-concrete:Data model');
    expect(r.valid).toBe(false);
  });

  test('a field table or an explicit N/A satisfies the data model rule', () => {
    const table = design().replace(/CREATE TABLE properties[^\n]*/, '| column | type |\n|---|---|\n| id | bigint |');
    expect(codes(evaluateDesign(table))).not.toContain('section-not-concrete:Data model');
    const na = design().replace(/CREATE TABLE properties[^\n]*/, 'N/A — no persisted state; the CLI is stateless and writes stdout only.');
    expect(codes(evaluateDesign(na))).not.toContain('section-not-concrete:Data model');
  });

  test('interfaces without any concrete surface are invalid', () => {
    const md = design().replace('FIRECRAWL_API_URL, DATABASE_URL; CLI: npm run ingest.', 'It talks to the scraping service and the database.');
    expect(codes(evaluateDesign(md))).toContain('section-not-concrete:Interfaces');
  });

  test('a data flow with no failure path is invalid', () => {
    const md = design().replace(' A failed fetch retries 3x with backoff, then is logged and skipped.', '');
    expect(codes(evaluateDesign(md))).toContain('section-not-concrete:Data flow');
  });

  test('a diagram does not stand in for the schema or the failure-path prose', () => {
    const md = design()
      .replace(/CREATE TABLE properties[^\n]*/, 'A properties table.')
      .replace(' A failed fetch retries 3x with backoff, then is logged and skipped.', '');
    expect(codes(evaluateDesign(md))).toEqual(expect.arrayContaining(['section-not-concrete:Data model', 'section-not-concrete:Data flow']));
    expect(codes(evaluateDesign(md))).not.toContain('missing-diagram:Data model');
  });

  test('a too-short section is invalid; Decisions is exempt', () => {
    const md = design().replace('imot.bg may render client-side; spike before compose.', 'Rendering.');
    const r = evaluateDesign(md);
    expect(codes(r)).toContain('section-too-short:Risks');
    expect(codes(r).some((c) => c.endsWith(':Decisions'))).toBe(false);
  });

  test('the test strategy must map every PRD acceptance criterion by number', () => {
    const r = evaluateDesign(design(), { prdAcceptanceCriteria: ['upsert idempotent', 'invalid rejected', 'report written'] });
    expect(r.unmappedAcs).toEqual(['AC3']);
    expect(codes(r)).toContain('acs-not-mapped:Test strategy');
    expect(r.valid).toBe(false);
    expect(evaluateDesign(design(), { prdAcceptanceCriteria: ['a', 'b'] }).valid).toBe(true);
  });

  test('linked ADRs must be recorded and complete', () => {
    const complete = dec.newDecision({
      id: 'DEC-0001', summary: 'Listing identity by (source, source_listing_id)', created: 't',
      options: [{ id: 'natural', description: 'Natural key — stable across runs' }, { id: 'hash', description: 'Rejected: content hash changes on edits' }],
      context: 'Listings are re-fetched daily', rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing', consequences: 'Unique index required',
    });
    expect(evaluateDesign(design(), { decisions: { 'DEC-0001': complete } }).valid).toBe(true);

    const missing = evaluateDesign(design(), { decisions: { 'DEC-0001': null } });
    expect(missing.adrIssues.join(' ')).toMatch(/DEC-0001: linked but not recorded/);
    expect(missing.valid).toBe(false);

    const anemic = dec.newDecision({ id: 'DEC-0001', summary: 's', created: 't', options: [{ id: 'a', description: 'a' }] });
    const r = evaluateDesign(design(), { decisions: { 'DEC-0001': anemic } });
    expect(r.adrIssues.join(' ')).toMatch(/missing context/);
    expect(r.adrIssues.join(' ')).toMatch(/1 option/);
    expect(r.valid).toBe(false);
  });
});

describe('evaluateDesignFile — cross-artifact checks from disk', () => {
  function project({ prdAcs, withDecision = true }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-file-'));
    fs.mkdirSync(path.join(root, 'docs', 'design'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'prd', 'sso.md'), ['## Acceptance criteria', ...prdAcs.map((a) => `- [ ] ${a}`), ''].join('\n'));
    fs.writeFileSync(path.join(root, 'docs', 'design', 'sso.md'), design().replace('feature: sso', 'feature: sso\nrelatedPrd: docs/prd/sso.md'));
    if (withDecision) {
      dec.writeDecision(root, dec.newDecision({
        id: 'DEC-0001', summary: 'identity', created: 't', context: 'c', rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing', consequences: 'q',
        options: [{ id: 'a', description: 'chosen because stable' }, { id: 'b', description: 'rejected: unstable' }],
      }));
    }
    return root;
  }

  test('loads the PRD ACs and linked ADRs relative to root', () => {
    const root = project({ prdAcs: ['one', 'two'] });
    try {
      expect(evaluateDesignFile(path.join(root, 'docs', 'design', 'sso.md'), { root }).valid).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('an unmapped PRD AC and an unrecorded ADR both fail', () => {
    const root = project({ prdAcs: ['one', 'two', 'three'], withDecision: false });
    try {
      const r = evaluateDesignFile(path.join(root, 'docs', 'design', 'sso.md'), { root });
      expect(r.unmappedAcs).toEqual(['AC3']);
      expect(r.adrIssues.join(' ')).toMatch(/not recorded/);
      expect(r.valid).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a relatedPrd escaping the root is ignored (no AC check)', () => {
    const root = project({ prdAcs: ['one', 'two', 'three'] });
    try {
      const file = path.join(root, 'docs', 'design', 'sso.md');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('relatedPrd: docs/prd/sso.md', 'relatedPrd: ../../etc/passwd').replace('feature: sso', 'feature: nope'));
      expect(evaluateDesignFile(file, { root }).unmappedAcs).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('evaluateDesign — advisory tier', () => {
  test('draft status is advisory, not blocking', () => {
    const r = evaluateDesign(design({ status: 'draft' }));
    expect(r.valid).toBe(true); // structure + ADR link satisfied
    expect(r.advisory.map((a) => a.code)).toContain('not-approved');
  });
});

describe('evaluateDesign — placeholders map nothing', () => {
  test('a migration skeleton "<AC1 — …>" does not satisfy the AC mapping', () => {
    const md = design().replace('- AC1 — integration: upsert is idempotent', '<AC1 — test layer + what proves it: "upsert idempotent">');
    expect(evaluateDesign(md, { prdAcceptanceCriteria: ['a', 'b'] }).unmappedAcs).toEqual(['AC1']);
  });
});

describe('evaluateDesign — architecture overview', () => {
  const arch = { path: 'docs/architecture/overview.md', valid: true, reasons: [], components: ['Orders', 'Payments'] };
  const codes = (r) => r.substanceIssues.map((i) => i.code);
  const withArch = (md) => md.replace('feature: sso', 'feature: sso\narchitecture: docs/architecture/overview.md');

  test('a design referencing the overview and naming a component passes', () => {
    const md = withArch(design()).replace('discovery → fetch', 'Orders: discovery → fetch');
    expect(evaluateDesign(md, { architecture: arch }).valid).toBe(true);
  });

  test('not referencing the overview, or naming no component, is invalid', () => {
    const r = evaluateDesign(design(), { architecture: arch });
    expect(codes(r)).toEqual(expect.arrayContaining(['architecture-not-referenced', 'no-component-named']));
    expect(r.valid).toBe(false);
  });

  test('declaring a new component satisfies the naming rule', () => {
    const md = withArch(design()).replace('discovery → fetch', 'New component: Ingestor. discovery → fetch');
    expect(codes(evaluateDesign(md, { architecture: arch }))).not.toContain('no-component-named');
  });

  test('a declared new component must be in the overview and have a valid component doc', () => {
    const md = withArch(design()).replace('discovery → fetch', 'New component: **Ingestor**. Orders: discovery → fetch');
    expect(codes(evaluateDesign(md, { architecture: arch }))).toContain('new-component-not-in-overview');

    const listed = { ...arch, components: [...arch.components, 'Ingestor'] };
    const missingDoc = { ...listed, componentDocs: [{ name: 'Ingestor', path: 'docs/architecture/components/ingestor.md', exists: false, valid: false, reasons: [] }] };
    const r = evaluateDesign(md, { architecture: missingDoc });
    expect(r.reasons.join(' ')).toContain('write docs/architecture/components/ingestor.md');

    const withDoc = { ...listed, componentDocs: [{ name: 'Ingestor', path: 'docs/architecture/components/ingestor.md', exists: true, valid: true, reasons: [] }] };
    expect(evaluateDesign(md, { architecture: withDoc }).valid).toBe(true);
  });

  test('declaredNewComponents reads each declaration and ignores the template placeholder', () => {
    expect(declaredNewComponents('New component: `Ingestor` (Go). Also new component: Ledger, and New component: <name>')).toEqual(['Ingestor', 'Ledger']);
  });

  test('an incomplete overview blocks every design', () => {
    const md = withArch(design()).replace('discovery → fetch', 'Orders: discovery → fetch');
    const r = evaluateDesign(md, { architecture: { ...arch, valid: false, reasons: ['missing sections: Invariants'] } });
    expect(r.reasons.join(' ')).toMatch(/architecture overview docs\/architecture\/overview\.md is incomplete \(missing sections: Invariants\)/);
  });
});

describe('evaluateDesign — feature architecture', () => {
  const arch = { path: 'docs/architecture/overview.md', valid: true, reasons: [], components: ['Orders', 'Payments', 'Search'] };
  const feature = { feature: 'sso', path: 'docs/architecture/features/sso.md', exists: true, valid: true, reasons: [], components: ['Orders', 'Payments'] };
  const codes = (r) => r.substanceIssues.map((i) => i.code);
  const md = design().replace('feature: sso', 'feature: sso\narchitecture: docs/architecture/overview.md').replace('discovery → fetch', 'Orders calls Payments: discovery → fetch');

  test('a design inside its valid feature architecture passes', () => {
    expect(evaluateDesign(md, { architecture: arch, featureArchitecture: feature }).valid).toBe(true);
  });

  test('a missing feature architecture blocks the design and names the file to write', () => {
    const r = evaluateDesign(md, { architecture: arch, featureArchitecture: { ...feature, exists: false, valid: false } });
    expect(codes(r)).toContain('no-feature-architecture');
    expect(r.substanceIssues.find((i) => i.code === 'no-feature-architecture').path).toBe('docs/architecture/features/sso.md');
  });

  test('an invalid feature architecture is reported once, not again as an overview failure', () => {
    const reason = 'docs/architecture/features/sso.md: missing sections: Contracts';
    const r = evaluateDesign(md, {
      architecture: { ...arch, valid: false, reasons: [reason] },
      featureArchitecture: { ...feature, valid: false, reasons: ['missing sections: Contracts'] },
    });
    expect(codes(r)).toContain('feature-architecture-invalid');
    expect(codes(r)).not.toContain('architecture-invalid');
  });

  test('another feature\'s invalid doc still blocks through the overview', () => {
    const r = evaluateDesign(md, { architecture: { ...arch, valid: false, reasons: ['docs/architecture/features/billing.md: missing sections: Contracts'] }, featureArchitecture: feature });
    expect(codes(r)).toContain('architecture-invalid');
  });

  test('a design changing a component its feature architecture does not list is rejected', () => {
    const r = evaluateDesign(md.replace('Orders calls Payments', 'Orders calls Payments and Search'), { architecture: arch, featureArchitecture: feature });
    expect(codes(r)).toContain('component-not-in-feature-architecture');
    expect(r.reasons.join(' ')).toMatch(/changes Search/);
  });

  test('without the input the check is skipped', () => {
    expect(codes(evaluateDesign(md, { architecture: arch }))).not.toContain('no-feature-architecture');
  });
});

describe('evaluateDesignFile — feature architecture from disk', () => {
  const { architectureDoc, writeComponentDocs, writeFeatureDoc } = require(path.join(ROOT, 'tests', 'helpers', 'architecture-doc.js'));

  test('a design with an overview needs docs/architecture/features/<feature>.md, then passes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-feature-'));
    try {
      fs.mkdirSync(path.join(root, 'docs', 'design'), { recursive: true });
      fs.mkdirSync(path.join(root, 'docs', 'architecture'), { recursive: true });
      fs.writeFileSync(path.join(root, 'docs', 'architecture', 'overview.md'), architectureDoc());
      writeComponentDocs(root);
      const file = path.join(root, 'docs', 'design', 'checkout.md');
      fs.writeFileSync(file, design().replace('feature: sso', 'feature: checkout\narchitecture: docs/architecture/overview.md').replace('discovery → fetch', 'Orders charges through Payments: discovery → fetch'));
      dec.writeDecision(root, dec.newDecision({
        id: 'DEC-0001', summary: 'identity', created: 't', context: 'c', rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing', consequences: 'q',
        options: [{ id: 'a', description: 'chosen because stable' }, { id: 'b', description: 'rejected: unstable' }],
      }));
      const before = evaluateDesignFile(file, { root });
      expect(before.substanceIssues.map((i) => i.code)).toContain('no-feature-architecture');

      writeFeatureDoc(root);
      const after = evaluateDesignFile(file, { root });
      expect(after.reasons).toEqual([]);
      expect(after.valid).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('evaluateDesign — greenfield architecture', () => {
  test('an untouched architecture scaffold does not block the first design (advisory instead)', () => {
    const fs = require('fs');
    const { evaluateArchitecture } = require(path.join(ROOT, 'decision-engine', 'architecture-context.js'));
    const scaffold = evaluateArchitecture(fs.readFileSync(path.join(ROOT, 'docs', 'architecture', '_template.md'), 'utf8'));
    expect(scaffold.scaffold).toBe(true);
    const r = evaluateDesign(design(), { architecture: scaffold });
    expect(r.valid).toBe(true);
    expect(r.advisory.map((a) => a.code)).toContain('architecture-greenfield');
  });

  test('a partly written overview is not a scaffold and still blocks', () => {
    const { evaluateArchitecture } = require(path.join(ROOT, 'decision-engine', 'architecture-context.js'));
    const partial = evaluateArchitecture('## System overview\nAn order-book data warehouse for prediction markets.\n');
    expect(partial.scaffold).toBe(false);
    expect(evaluateDesign(design(), { architecture: partial }).valid).toBe(false);
  });
});

describe('evaluateDesign — diagrams', () => {
  const codes = (r) => r.substanceIssues.filter((i) => i.code === 'missing-diagram').map((i) => i.section);

  test('missing component, sequence and ER diagrams are each reported', () => {
    const md = design().replace(/```mermaid[\s\S]*?```/g, '');
    expect(codes(evaluateDesign(md)).sort()).toEqual(['Architecture', 'Data flow', 'Data model']);
    expect(evaluateDesign(md).valid).toBe(false);
  });

  test('a stateless design needs no ER diagram', () => {
    const md = design().replace(/CREATE TABLE properties[^\n]*\n```mermaid\nerDiagram[\s\S]*?```/, 'N/A — no persisted state; the CLI is stateless and writes stdout only.');
    expect(codes(evaluateDesign(md))).not.toContain('Data model');
  });
});

const INTERVIEW = [
  '## Design interview',
  '| Question | Answer | Answered by | Date |',
  '|---|---|---|---|',
  '| Why are we building this, and what does the business get? | Analysts re-key listings by hand and miss price drops. | Stefan | 2026-12-12 |',
  '| Which alternatives were considered and why did they lose? | A vendor feed was rejected: it lacks listing history. | Stefan | 2026-12-12 |',
  '| What does a wrong or failed outcome cost? | Duplicate listings skew the price index analysts quote. | Stefan | 2026-12-12 |',
].join('\n');

const CONTRACTS = [
  '## External contracts',
  '| Call | Auth | Rate limit / cost | Pagination | Nullable / optional fields | Errors | Verified |',
  '|---|---|---|---|---|---|---|',
  '| GET /listings | none | 2 req/s, cost 1 | page param | price absent on withdrawn listings | 429 backoff | 2026-12-04 curl probe, headers + 3 sample responses |',
].join('\n');

describe('evaluateDesign — identifier walkthrough and decision reasons', () => {
  const v2 = (md) => `${md.replace('feature: sso', 'feature: sso\ndesignStyle: v2\nexternalContracts: none\npriorArt: none')}\n${INTERVIEW}\n`;
  const adr = () => dec.newDecision({
    id: 'DEC-0001', summary: 'identity', created: 't', context: 'c', consequences: 'q',
    rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing',
    options: [{ id: 'a', description: 'Chosen: natural key keeps upserts idempotent' }, { id: 'b', description: 'Rejected: surrogate ids differ per fetch and duplicate rows' }],
  });

  test('a design that generates a client ref without a walkthrough is invalid', () => {
    const r = evaluateDesign(v2(design({ extra: '\nOrders carry a client_order_ref built by the worker.' })), { decisions: { 'DEC-0001': adr() } });
    expect(r.valid).toBe(false);
    expect(r.substanceIssues.map((i) => i.code)).toContain('identifier-walkthrough-missing');
  });

  test('a design without any generated identifier needs no walkthrough', () => {
    expect(evaluateDesign(v2(design()), { decisions: { 'DEC-0001': adr() } }).substanceIssues).toEqual([]);
  });

  test('a legacy design (no designStyle) is not held to the new rules and gets an advisory', () => {
    const legacy = design({ extra: '\nOrders carry a client_order_ref built by the worker.' }).replace(/- DEC-0001 —[^\n]*/, 'DEC-0001 listing identity.');
    const r = evaluateDesign(legacy, { decisions: { 'DEC-0001': adr() } });
    expect(r.substanceIssues).toEqual([]);
    expect(r.advisory.map((a) => a.code)).toContain('design-style-legacy');
  });

  test('a Decisions line that only says what was decided is rejected', () => {
    const r = evaluateDesign(v2(design()).replace(/- DEC-0001 —[^\n]*/, 'DEC-0001 listing identity.'), { decisions: { 'DEC-0001': adr() } });
    expect(r.substanceIssues.map((i) => i.code)).toEqual(['decision-no-reason']);
  });
});

describe('evaluateDesign — external contracts and design interview (designStyle v2)', () => {
  const adr = () => dec.newDecision({
    id: 'DEC-0001', summary: 'identity', created: 't', context: 'c', consequences: 'q',
    rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing',
    options: [{ id: 'a', description: 'Chosen: natural key keeps upserts idempotent' }, { id: 'b', description: 'Rejected: surrogate ids differ per fetch and duplicate rows' }],
  });
  const v2 = (fm, ...extra) => design().replace('feature: sso', `feature: sso\ndesignStyle: v2\npriorArt: none${fm ? `\n${fm}` : ''}`) + `\n${extra.join('\n\n')}\n`;
  const issueCodes = (md, opts) => evaluateDesign(md, { decisions: { 'DEC-0001': adr() }, ...opts }).substanceIssues.map((i) => i.code);

  test('a v2 design without the interview is blocked', () => {
    expect(issueCodes(v2('externalContracts: none'))).toEqual(['design-interview-missing']);
  });

  test('a v2 design with the interview and no external calls is valid', () => {
    const r = evaluateDesign(v2('externalContracts: none', INTERVIEW), { decisions: { 'DEC-0001': adr() } });
    expect(r.substanceIssues).toEqual([]);
  });

  test('an external design with no External contracts section is blocked', () => {
    expect(issueCodes(v2('externalContracts: required', INTERVIEW))).toContain('external-contracts-missing');
  });

  test('an external design with evidenced contracts still needs the assumed-behaviour answer', () => {
    const codes = issueCodes(v2('externalContracts: required', CONTRACTS, INTERVIEW));
    expect(codes).toEqual(['design-interview-topic-missing']);
  });

  test('an external design with contracts and a full interview is valid', () => {
    const interview = `${INTERVIEW}\n| Which external venue behaviour is assumed? | The listing site paginates by page number; seen on three pages. | Stefan | 2026-12-12 |`;
    const r = evaluateDesign(v2('externalContracts: required', CONTRACTS, interview), { decisions: { 'DEC-0001': adr() } });
    expect(r.substanceIssues).toEqual([]);
    expect(r.valid).toBe(true);
  });

  test('an unverified contract row blocks the design', () => {
    const unverified = CONTRACTS.replace('2026-12-04 curl probe, headers + 3 sample responses', 'assumed from the docs');
    expect(issueCodes(v2('externalContracts: none', unverified, INTERVIEW))).toContain('external-contract-unverified');
  });

  test('a spike-only contract row is advisory', () => {
    const spiked = CONTRACTS.replace('2026-12-04 curl probe, headers + 3 sample responses', 'AISDLC-0086 spike');
    const r = evaluateDesign(v2('externalContracts: none', spiked, INTERVIEW), { decisions: { 'DEC-0001': adr() } });
    expect(r.substanceIssues).toEqual([]);
    expect(r.advisory.map((a) => a.code)).toContain('external-contract-provisional');
  });

  test('the External contracts section never satisfies Interfaces by alias', () => {
    const md = v2('externalContracts: none', CONTRACTS, INTERVIEW).replace('## Interfaces', '## Interfaces & API surface');
    expect(issueCodes(md)).toEqual([]);
  });

  test('a legacy design is not held to the external-contract or interview rules', () => {
    const r = evaluateDesign(design({ extra: '\nIt calls a third-party webhook.' }));
    expect(r.substanceIssues.map((i) => i.code)).not.toContain('external-contracts-missing');
    expect(r.substanceIssues.map((i) => i.code)).not.toContain('design-interview-missing');
  });
});

describe('evaluateDesign — prior art (designStyle v2)', () => {
  const adr = () => dec.newDecision({
    id: 'DEC-0001', summary: 'identity', created: 't', context: 'c', consequences: 'q',
    rationale: 'A natural key is stable across daily re-fetches, so an upsert never duplicates a listing',
    options: [{ id: 'a', description: 'Chosen: natural key keeps upserts idempotent' }, { id: 'b', description: 'Rejected: surrogate ids differ per fetch and duplicate rows' }],
  });
  const PRIOR = [
    '## Prior art',
    '| Precedent | Kind | What it does | We take | We reject (and why) | Evidence |',
    '|---|---|---|---|---|---|',
    '| NautilusTrader | external | order state machine | reconcile by the venue order id | its in-memory cache, ours must survive restarts | https://nautilustrader.io/docs |',
    '| hummingbot | external | weighted token bucket | cost per endpoint | its global lock, it serialises venues | https://hummingbot.org/connectors |',
    '| Kalshi client pacing | internal | host limiter gate | the shared gate and breaker | one token per request | internal/venue/hostlimit/gate.go |',
  ].join('\n');
  const PREC_ROW = '| What have we or others already built that solves this, and what did we learn? | Kalshi paces by token cost; we reuse that gate. | Stefan | 2026-12-12 |';
  const make = (fm, ...extra) => design().replace('feature: sso', `feature: sso\ndesignStyle: v2\nexternalContracts: none${fm ? `\n${fm}` : ''}`) + `\n${extra.join('\n\n')}\n`;
  const interview = `${INTERVIEW}\n${PREC_ROW}`;
  const run = (md, pathExists) => evaluateDesign(md, { decisions: { 'DEC-0001': adr() }, pathExists });
  const codes = (r) => r.substanceIssues.map((i) => i.code);

  test('a v2 design without a Prior art section is blocked', () => {
    expect(codes(run(make('', interview)))).toContain('prior-art-missing');
  });

  test('prior art plus the precedent answer in the interview is valid', () => {
    const r = run(make('', PRIOR, interview), (p) => p === 'internal/venue/hostlimit/gate.go');
    expect(r.substanceIssues).toEqual([]);
    expect(r.valid).toBe(true);
  });

  test('an internal precedent whose path is not in the repo is blocked', () => {
    expect(codes(run(make('', PRIOR, interview), () => false))).toEqual(['prior-art-internal-path-missing']);
  });

  test('prior art without the precedent interview answer is blocked', () => {
    expect(codes(run(make('', PRIOR, INTERVIEW), () => true))).toEqual(['design-interview-topic-missing']);
  });

  test('priorArt: none skips both the section and the interview topic', () => {
    expect(run(make('priorArt: none', INTERVIEW)).substanceIssues).toEqual([]);
  });

  test('the Prior art section never satisfies another section by alias', () => {
    const md = make('priorArt: none', PRIOR, INTERVIEW).replace('## Context', '## Problem and context');
    expect(codes(run(md, () => true))).toEqual([]);
  });
});
