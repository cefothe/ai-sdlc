// Discovery-interview gate — the business WHY of a PRD, in the operator's words,
// recorded before the PRD is approved. The product panel proposes; the operator
// says who is hurt and what it costs, what success is worth, why now, what else
// could solve it and (for integrations) which outside systems it depends on.
// Engine: interview-gate.js. Enforced for PRDs with `interviewStyle: v2`.

const { interviewIssues } = require('./interview-gate');
const { externalContractsRequired } = require('./external-contracts');

const TOPICS = [
  { key: 'cost-today', re: /\bhurt\b|\baffected\b|\btoday\b|\bcosts? (them|us)\b/i, label: 'who is hurt today and what it costs them' },
  { key: 'value', re: /\bworth\b|\bsuccess\b|\bvalue\b/i, label: 'what success is worth to the business and how we will know' },
  { key: 'why-now', re: /\bwhy now\b|\bif we (?:do not|don't)\b|\bnot build\b|\bwait\b/i, label: 'why now and what happens if it is not built' },
  { key: 'alternatives', re: /\belse\b|\balternative|\bbuy\b|\bdoing nothing\b|\bmanual\b/i, label: 'what else could solve it (buy, a manual process, doing nothing) and why not' },
  { key: 'external', re: /\boutside\b|\bexternal\b|\bvendor\b|\bvenue\b|\bdepend/i, label: 'which outside systems or data it depends on and who owns the access', when: ({ external }) => external },
];

// First match wins; the narrower topics are tried before the broad ones.
const CLASSIFY = ['why-now', 'alternatives', 'external', 'cost-today', 'value'];

// Issues for the "Discovery interview" section content.
// `external` is true when the PRD depends on a system the product does not own.
function prdInterviewIssues(content, { external = false } = {}) {
  return interviewIssues(content, { section: 'Discovery interview', codePrefix: 'prd-interview', topics: TOPICS, classify: CLASSIFY, ctx: { external } });
}

// Whether the PRD depends on outside systems (frontmatter labels/externalContracts, else its text).
function prdIsExternal(frontmatter, text) {
  return externalContractsRequired(frontmatter, text);
}

module.exports = { prdInterviewIssues, prdIsExternal, TOPICS };
