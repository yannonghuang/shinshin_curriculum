// Reading JSON out of an LLM reply.
//
// Models copy quoted source text verbatim, so a teacher's 如"课堂教学vs社区传承"
// arrives as an unescaped " inside a JSON string and JSON.parse fails
// ("Expected ',' or ']' after array element"). parseLlmJson strips a code
// fence / stray prose, and if the strict parse fails, escapes the quotes
// (and raw line breaks) that sit inside a string before trying again.

// A " inside a string closes it only if what follows (after whitespace) is
// structural: , ] } : or the end. For "," also require that a value or key
// follows, so 如"甲",乙 stays inside the string.
function isClosingQuote(s, i) {
  let j = i + 1;
  while (j < s.length && /\s/.test(s[j])) j++;
  if (j >= s.length) return true;
  const n = s[j];
  if (n === "]" || n === "}" || n === ":") return true;
  if (n !== ",") return false;
  let k = j + 1;
  while (k < s.length && /\s/.test(s[k])) k++;
  return k >= s.length || /["{[\]}\d\-tfn]/.test(s[k]);
}

function repairJson(s) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      out += c;
      if (c === '"') inStr = true;
      continue;
    }
    if (c === "\\") {
      out += c + (i + 1 < s.length ? s[i + 1] : "");
      i++;
    } else if (c === '"') {
      if (isClosingQuote(s, i)) {
        out += c;
        inStr = false;
      } else {
        out += '\\"';
      }
    } else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else out += c;
  }
  return out;
}

// The outermost {...} or [...] of the reply (whichever starts first).
function extractJson(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*|\s*```$/g, "")
    .trim();
  const o = text.indexOf("{");
  const a = text.indexOf("[");
  const start = o < 0 ? a : a < 0 ? o : Math.min(o, a);
  if (start < 0) return text;
  const end = text.lastIndexOf(text[start] === "{" ? "}" : "]");
  return end > start ? text.slice(start, end + 1) : text.slice(start);
}

function parseLlmJson(raw) {
  const text = extractJson(raw);
  try {
    return JSON.parse(text);
  } catch (e) {
    try {
      return JSON.parse(repairJson(text));
    } catch {
      throw e; // report the original position, not the repaired one
    }
  }
}

// For prompts: keep quotes inside JSON strings from breaking the JSON.
const JSON_QUOTE_RULE = "JSON 字符串内如需引号（包括引用原文中的引号），一律改用中文引号“”或「」，不要使用英文双引号 \"。";

module.exports = { parseLlmJson, repairJson, extractJson, JSON_QUOTE_RULE };
