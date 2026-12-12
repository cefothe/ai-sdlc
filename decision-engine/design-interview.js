// Design-interview gate — the operator's answers to the design questions, recorded
// in the design before its ADRs are locked. Engine: interview-gate.js.

const { interviewIssues, interviewTable, MIN_ANSWER_CHARS } = require('./interview-gate');

// Topics every design must settle. `when` limits a topic to designs that need it.
const TOPICS = [
  { key: 'why', re: /\bwhy\b|\bbusiness\b|\bgoal\b|\bvalue\b/i, label: 'why this is being built and what the business gets' },
  { key: 'alternatives', re: /\balternative|\brejected\b|\binstead\b|\bconsidered\b/i, label: 'which alternatives were considered and why they lost' },
  { key: 'failure-cost', re: /\bfail|\bwrong\b|\bcost of\b|\bimpact\b|\bblast\b/i, label: 'what a wrong or failed outcome costs' },
  { key: 'precedent', re: /\bprecedent\b|\bprior\b|\balready (?:built|solved|exist)|\bsibling\b|\bothers\b/i, label: 'what we or others already built that solves this, and what we learned from it', when: ({ precedent }) => precedent },
  { key: 'assumptions', re: /\bassum|\bexternal\b|\bvenue\b|\bvendor\b|\bupstream\b/i, label: 'which behaviour of outside systems is assumed', when: ({ external }) => external },
];

// "why did they lose?" is an alternatives question, not the business "why" (the fallback).
const CLASSIFY = ['precedent', 'alternatives', 'failure-cost', 'assumptions', 'why'];

// Issues for the "Design interview" section content.
// `external` is true when the design integrates a system it does not own;
// `precedent` is false when the design opted out of prior art.
function designInterviewIssues(content, { external = false, precedent = true } = {}) {
  return interviewIssues(content, { section: 'Design interview', codePrefix: 'design-interview', topics: TOPICS, classify: CLASSIFY, ctx: { external, precedent } });
}

module.exports = { designInterviewIssues, interviewTable, TOPICS, MIN_ANSWER_CHARS };
