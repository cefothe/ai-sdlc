// Interview gate — a document records WHY, in the human's words, before its
// decisions are locked. The agents propose; the operator answers a fixed set of
// questions, and the answers live in the document so the planner, implementer and
// reviewers can tell a deliberate choice from an agent's default.
//
// The interview section is a table: Question | Answer | Answered by | Date.
// Every applicable topic needs a row whose answer is substantive and whose
// "Answered by" names a person (an agent cannot answer for the operator).
// The PRD (discovery interview) and the design (design interview) share this
// engine and differ only in their topics.

const { parseTables, columnIndex } = require('./md-tables');

const MIN_ANSWER_CHARS = 20;
const AGENT_ANSWERER_RE = /\b(claude|agent|assistant|ai|gpt|codex|architect|bot|auto)\b/i;
const PLACEHOLDER_RE = /^(?:[-–—?]|n\/?a|none|tbd|todo|<.*>|)$/i;

function interviewTable(content) {
  return parseTables(content).find((t) => columnIndex(t, /\bquestion\b/i) !== -1 && columnIndex(t, /\banswer\b/i) !== -1) || null;
}

// A question belongs to ONE topic: the first in `classify` whose pattern matches.
function topicOf(topics, classify, question) {
  return classify.find((key) => topics.find((t) => t.key === key).re.test(question)) || null;
}

// Issues for an interview section's content.
//   section     heading name used in messages ('Design interview')
//   codePrefix  issue-code prefix ('design-interview')
//   topics      [{ key, re, label, when?(ctx) }] in the order they are reported
//   classify    topic keys in the order a question is matched against them
//   ctx         passed to each topic's `when`
function interviewIssues(content, { section, codePrefix, topics, classify, ctx = {} }) {
  const table = interviewTable(content);
  if (!table) {
    return [{ code: `${codePrefix}-no-table`, section, message: `${section} has no Question | Answer | Answered by | Date table — ask the operator the questions (AskUserQuestion) and record each answer here` }];
  }
  const q = columnIndex(table, /\bquestion\b/i);
  const a = columnIndex(table, /\banswer\b/i);
  const by = columnIndex(table, /\banswered\s*by\b|\bwho\b|\bowner\b/i);
  if (by === -1) {
    return [{ code: `${codePrefix}-no-answerer`, section, message: `${section} has no "Answered by" column — each answer must name the person who gave it` }];
  }
  const issues = [];
  const answered = table.cells.filter((row) => {
    const answer = row[a] || '';
    return answer.length >= MIN_ANSWER_CHARS && !PLACEHOLDER_RE.test(answer);
  });
  for (const topic of topics) {
    if (topic.when && !topic.when(ctx)) continue;
    const row = answered.find((r) => topicOf(topics, classify, r[q] || '') === topic.key);
    if (!row) {
      issues.push({ code: `${codePrefix}-topic-missing`, section, message: `${section} has no answered question about ${topic.label} (answer >= ${MIN_ANSWER_CHARS} chars)` });
    } else if (!row[by] || PLACEHOLDER_RE.test(row[by]) || AGENT_ANSWERER_RE.test(row[by])) {
      issues.push({ code: `${codePrefix}-agent-answer`, section, message: `${section}: the answer about ${topic.label} is not attributed to a person ("${row[by] || ''}") — the operator answers, an agent does not answer for them` });
    }
  }
  return issues;
}

module.exports = { interviewIssues, interviewTable, topicOf, MIN_ANSWER_CHARS, AGENT_ANSWERER_RE, PLACEHOLDER_RE };
