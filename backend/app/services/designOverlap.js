// Marks the passages of a 课时's 实施 content that repeat the plan's own
// 设计方案 -- teachers often paste the planned 教学过程 into the 实施记录.
// For 实施 scoring that text is the plan, not evidence of what happened, yet
// the model scored it as 示范 evidence (plan 188: 74.5 by a careful manual
// read, 91.5–100 by the model). The check is done in code, sentence by
// sentence, so it doesn't depend on the model noticing.

const SHINGLE = 4; // characters per shingle
const MIN_SENTENCE = 16; // shorter sentences (labels, short answers) are never marked
const OVERLAP = 0.6; // share of a sentence's shingles found in the design

const OPEN = "〔设计原文〕";
const CLOSE = "〔/设计原文〕";

// Only CJK, letters and digits: whitespace, punctuation and numbering
// differences shouldn't hide a copy.
const normalize = (text) => String(text || "").replace(/[^\p{L}\p{N}]/gu, "");

const shinglesOf = (norm) => {
  const set = new Set();
  for (let i = 0; i + SHINGLE <= norm.length; i += 1) set.add(norm.slice(i, i + SHINGLE));
  return set;
};

// Sentence pieces, keeping their terminators and newlines so the text can be
// put back together unchanged.
const splitSentences = (text) => String(text || "").match(/[^。！？!?；;\n]*(?:[。！？!?；;]+|\n|$)/g).filter((s) => s !== "");

const isCopied = (sentence, designShingles) => {
  const norm = normalize(sentence);
  if (norm.length < MIN_SENTENCE) return false;
  let total = 0;
  let hit = 0;
  for (let i = 0; i + SHINGLE <= norm.length; i += 1) {
    total += 1;
    if (designShingles.has(norm.slice(i, i + SHINGLE))) hit += 1;
  }
  return total > 0 && hit / total >= OVERLAP;
};

// Builds a reusable matcher for one design text.
function buildMatcher(designText) {
  const designShingles = shinglesOf(normalize(designText));
  // Wraps each run of copied sentences in 〔设计原文〕…〔/设计原文〕 and
  // reports what share of the (normalized) text was copied.
  return function markCopied(text) {
    const pieces = splitSentences(text);
    let out = "";
    let inRun = false;
    let copiedChars = 0;
    let totalChars = 0;
    for (const piece of pieces) {
      const n = normalize(piece).length;
      totalChars += n;
      const copied = designShingles.size > 0 && isCopied(piece, designShingles);
      if (copied) copiedChars += n;
      if (copied && !inRun) { out += OPEN; inRun = true; }
      if (!copied && inRun && n > 0) { out += CLOSE; inRun = false; }
      out += piece;
    }
    if (inRun) out += CLOSE;
    return { text: out, copiedRatio: totalChars > 0 ? copiedChars / totalChars : 0 };
  };
}

// The note placed before a 课时's content when part of it repeats the design.
const overlapNote = (ratio) =>
  `（系统比对：本课时在线实施记录约 ${Math.round(ratio * 100)}% 的文字与设计方案高度重合，已用${OPEN}…${CLOSE}标出。这些是设计方案中的计划，不是实施证据；记录中其余内容与支撑材料照常计入。）`;

// Ratios below this aren't worth a note (a repeated 驱动问题 or goal line).
const NOTE_MIN_RATIO = 0.1;

module.exports = { buildMatcher, overlapNote, NOTE_MIN_RATIO, normalize, OPEN, CLOSE };
