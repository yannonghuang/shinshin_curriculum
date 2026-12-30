// 实施 AI 打分 by evidence frequency. A single model judgment of the whole
// 实施 swung widely between runs on the same input (plan 188: 87.5–98), so
// the work is split:
//   1. the model only FINDS evidence: one call per 课时 (reasoning off),
//      for every 评分要点 saying specific / general / none, with a verbatim
//      quote from that 课时's material;
//   2. the code checks each quote against the 课时's text (a quote that
//      isn't there is dropped) and turns the counts into points by fixed
//      rules per kind of 评分要点 (judge), and writes each item's reason
//      (which 课时 had evidence, an example quote, the rule, the 不足).
// Same evidence -> same score; in tests the spread fell to 0.5–3.5 points.
const llmClient = require("./llmClient");
const { parseLlmJson } = require("./llmJson");
const { splitPictures } = require("./transcriptFormat");

// ---- Kinds of 评分要点 ----
// recurring -- a practice that should run through the course (1.1 情感安全):
//              scored by the share of 课时 with evidence
// once      -- needs to be there, not repeated (2.1 驱动问题, 3.1 学科融合)
// chain     -- the 探究链条 over enough 课时 (2.2): coverage counted in code
// places    -- 学习空间 (3.3): field visits vs community resources in class
// growth    -- 变化/成长 (4.2, 4.3): specific evidence in several 课时 across
//              both halves of the course
// Matched on the item's name, so a regenerated standard with renumbered items
// still works; anything unmatched is recurring.
const KIND_PATTERNS = [
  ["chain", /持续探究|探究的完整性|探究链/],
  ["places", /学习空间|真实场域/],
  ["growth", /变化的证据|成长的证据|成长证据/],
  ["once", /驱动问题|学科融合|五育/],
];
const kindOf = (name) => (KIND_PATTERNS.find(([, re]) => re.test(name)) || ["recurring"])[0];

const RULE_TEXT = {
  recurring: "按有证据课时的占比计：≥60% 为示范，30%–59% 为合格，其余为萌芽（仅有概括描述的课时按半个计）",
  once: "有一处具体证据即达示范，出现在更多课时得分更高；只有概括描述为合格",
  places: "≥2 次真实场域学习为示范；1 次真实场域学习，或社区人员/资源进入课堂为合格；全程在教室为萌芽",
  chain: "有实施内容的课时达到示范要求的课时数且有迭代调整为示范，达到合格要求的课时数为合格",
  growth: "≥3 个课时有具体证据且前后半程都有（可见变化）为示范，有具体证据但不足 3 个课时或只在半程出现为合格",
};

const half = (x) => Math.round(x * 2) / 2;
const lerp = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t));

// 2.2's 课时 thresholds, read from the item text ("持续≥10课时", "8课时左右").
function chainThresholds(text) {
  const demo = String(text).match(/示范[：:][^；;]*?≥\s*(\d+)\s*课时/);
  const pass = String(text).match(/合格[：:][^；;]*?(\d+)\s*课时/);
  const hi = demo ? Number(demo[1]) : 10;
  return { hi, lo: pass ? Number(pass[1]) : Math.max(1, hi - 2) };
}

// Evidence for one item -> { pct of its points, band, spec, gen, ... }.
// ev: verified [{ lesson, level, iteration, place }]; ctx: { lessonCount,
// covered (课时 with any 实施 content), iteration (2.4 revision evidence,
// which also shows 2.2 iterated), chain: { hi, lo } }.
function judge(kind, ev, ctx) {
  const N = ctx.lessonCount;
  const spec = [...new Set(ev.filter((e) => e.level === "specific").map((e) => e.lesson))];
  const gen = [...new Set(ev.filter((e) => e.level !== "specific").map((e) => e.lesson))].filter((l) => !spec.includes(l));
  const sN = spec.length;
  const gN = gen.length;
  const out = (pct, band, extra) => ({ pct, band, spec, gen, ...extra });
  if (kind === "chain") {
    const { hi, lo } = ctx.chain;
    const covered = ctx.covered;
    const iter = ctx.iteration || ev.some((e) => e.iteration);
    if (covered >= hi && iter) return out(lerp(0.85, 1, sN / covered), "示范");
    if (covered >= lo) return out(lerp(0.6, 0.84, sN / covered), "合格");
    if (covered > 0) return out(lerp(0.2, 0.59, covered / lo), "萌芽");
    return out(0, "无证据");
  }
  if (kind === "places") {
    const field = [...new Set(ev.filter((e) => e.level === "specific" && e.place === "field").map((e) => e.lesson))];
    const comm = spec.filter((l) => !field.includes(l));
    const extra = { field, comm };
    if (field.length >= 2) return out([0, 0, 0.85, 0.925, 1][Math.min(field.length, 4)], "示范", extra);
    if (field.length === 1) return out(comm.length ? 0.84 : 0.75, "合格", extra);
    if (comm.length) return out(comm.length >= 2 ? 0.75 : 0.65, "合格", extra);
    if (gN) return out(0.4, "萌芽", extra);
    // The standard's 萌芽 is "全程在教室" -- a course that ran still earns it.
    return out(ctx.covered > 0 ? 0.2 : 0, ctx.covered > 0 ? "萌芽" : "无证据", extra);
  }
  if (sN + gN === 0) return out(0, "无证据");
  if (kind === "once") {
    return sN >= 1 ? out([0, 0.85, 0.925, 1][Math.min(sN, 3)], "示范") : out(lerp(0.6, 0.84, (gN - 1) / 2), "合格");
  }
  if (kind === "growth") {
    const early = spec.some((l) => l <= N / 2);
    const late = spec.some((l) => l > N / 2);
    if (sN >= 3 && early && late) return out(lerp(0.85, 1, (sN - 3) / Math.max(1, Math.ceil(N / 2) - 3)), "示范");
    if (sN >= 1) return out(lerp(0.6, 0.84, (sN - 1 + 0.5 * gN) / 3), "合格");
    return out(lerp(0.2, 0.59, gN / 3), "萌芽");
  }
  const c = (sN + 0.5 * gN) / N;
  if (c >= 0.6) return out(lerp(0.85, 1, (c - 0.6) / 0.4), "示范");
  if (c >= 0.3) return out(lerp(0.6, 0.84, (c - 0.3) / 0.3), "合格");
  return out(lerp(0.2, 0.59, c / 0.3), "萌芽");
}

// ---- Quote check ----
const norm = (t) => String(t || "").replace(/[^\p{L}\p{N}]/gu, "");
// The quote must be in the 课时's own text: verbatim (ignoring punctuation and
// spacing), or -- for a lightly trimmed one -- 80% of its 4-character pieces.
function quoteFound(sectionNorm, quote) {
  const q = norm(quote);
  if (!sectionNorm || q.length < 4) return false;
  if (sectionNorm.includes(q)) return true;
  if (q.length < 8) return false;
  let hit = 0;
  let total = 0;
  for (let i = 0; i + 4 <= q.length; i += 1) {
    total += 1;
    if (sectionNorm.includes(q.slice(i, i + 4))) hit += 1;
  }
  return hit / total >= 0.8;
}

// The picture a verified quote came from: { name, kind } when it's in one
// picture's reading (「已上传图片的内容识读」) and not in the 课时's own
// record or file text, else null.
function pictureOf(lessonText, quote) {
  const { before, pictures } = splitPictures(lessonText);
  if (!pictures.length || quoteFound(norm(before), quote)) return null;
  const hit = pictures.find((p) => quoteFound(norm(p.text), quote));
  return hit ? { name: hit.name, kind: hit.kind } : null;
}

// ---- The evidence prompt ----
const evidenceRules = ({ iterCodes, placeCodes }) => `要求：
1. level：specific（具体：写明了这节课中谁做了什么、说了什么、产出了什么、发生了什么，或有对应的学生作品、文件）、general（笼统）或 none（没有相关证据）。只有结论、没有具体经过的说法算 general，例如「学生积极参与」「效果良好」「激发了学生的内驱力」「提升了学生的合作素养」。
2. 证据类型以该要点的「证据来源」为准：教师对课堂中具体发生之事的描述算 specific；不得要求证据来源没有要求的证据类型（如学生原话、学生个案）。支撑材料与在线实施记录同等计入：文件中的文字按内容判断；文件名、说明和图片数量（如「包含 9 张图片」）可证明对应的过程照片、作品照片已上传（不要臆测照片画面）；「已上传图片的内容识读」中，学习单、学生作品的手写内容是学生本人所写，按学生的具体表现计 specific，课堂照片的画面描述可证明活动确已开展、学生确已动手。
3. quote：level 不是 none 时，从该课时材料中原样摘录一句话作证据（不超过 40 字），必须是原文，不要改写；以文件为证据时摘录文件名及其说明；以「已上传图片的内容识读」为证据时，摘录该图片识读中的手写内容或画面描述原文（不要只摘图片名称）。
4. 「〔此处与设计方案重合的文字已略去〕」处原是照抄设计方案的计划，不算证据。
5. 对 ${iterCodes}，若该课时有迭代调整、作品或方案修订的证据，加 "iteration": true。
6. 对 ${placeCodes}：学生走出教室在真实乡土场域学习（实地参观、观察、走访、访谈长辈或村民、社区调查、在场馆或社区讲解展演等）为 specific，加 "place": "field"；家长、手艺人、讲解员、长辈等社区人员进入课堂，或把社区实物带进课堂直接使用，也为 specific，加 "place": "community"；只用图片、视频、网上资料替代为 general。只有这个课时实际发生的才算。
7. 一节课通常只涉及部分要点，没有证据就如实写 none。`;

function evidenceSystemPrompt(items) {
  // Listed as "1.1 情感安全与表达：评价要点：…" (the points aren't needed here).
  const std = items.map((it) => `${it.name}：${it.criterion.replace(/^[^：:]*[：:]/, "")}`).join("\n");
  const codes = (pred) => items.filter(pred).map((it) => it.code).join(" 和 ") || "探究链条与反思修订类要点";
  const rules = evidenceRules({
    iterCodes: codes((it) => it.kind === "chain" || /反思与修订|修订/.test(it.name)),
    placeCodes: items.filter((it) => it.kind === "places").map((it) => it.name).join("、") || "学习空间类要点",
  });
  return (
    `你是乡土课程实施质量评审助手。本次任务只查找证据，不打分。\n\n评分要点（含评价要点、示范/合格/萌芽描述与证据来源）：\n${std}\n\n` +
    `你会收到课程的基本信息和其中一个课时的实施记录与支撑材料。对全部 ${items.length} 个评分要点逐一判断：这个课时里有没有支撑该要点的实施证据。\n\n${rules}\n\n` +
    `只输出 JSON，不要其他文字，items 按评分要点的顺序列出全部 ${items.length} 个（item 写评分要点编号，如 "${items[0].code}"）：\n` +
    `{"items": [{"item": "${items[0].code}", "level": "specific", "quote": "..."}, {"item": "${(items[1] || items[0]).code}", "level": "none", "quote": ""}]}`
  );
}

// The standard's itemized 评分要点, in order: { code ("1.1"), name, max,
// kind, criterion (the full text), dimension index }. Null unless every
// dimension is itemized (the evidence method needs per-item points).
function standardItems(standardContent, itemsOf) {
  const out = [];
  for (const [di, d] of standardContent.dimensions.entries()) {
    const items = itemsOf(d);
    if (!items) return null;
    items.forEach((it, k) => {
      const code = it.name.split(/\s/)[0];
      out.push({ code, name: it.name, max: it.max, kind: kindOf(it.name), criterion: String(d.criteria[k]), dim: di });
    });
  }
  return out.length ? out : null;
}

// Runs fn over xs with at most `limit` in flight.
async function mapLimit(xs, limit, fn) {
  const out = new Array(xs.length);
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next;
      next += 1;
      out[i] = await fn(xs[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}

const LESSON_CONCURRENCY = 4;

// One 课时 -> its evidence list. A reply that won't parse gets one retry.
async function findLessonEvidence({ system, head, lesson, items, chat }) {
  const codes = new Set(items.map((it) => it.code));
  for (let attempt = 0; ; attempt += 1) {
    const result = await chat({
      systemPrompt: system,
      messages: [{ role: "user", content: `${head}\n${lesson.text}` }],
      maxTokens: 3000,
      temperature: 0,
      // Finding evidence is reading, not judging: reasoning off cut output
      // ~7x and a 课时 from ~60s to ~8s, with a narrower spread.
      thinking: false,
    });
    try {
      const raw = String(result.text || "");
      const parsed = parseLlmJson(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
      const list = Array.isArray(parsed.items) ? parsed.items : [];
      return {
        model: result.model,
        evidence: list
          .filter((x) => x && x.level && x.level !== "none")
          .map((x) => ({
            item: String(x.item || "").trim().split(/\s/)[0],
            lesson: lesson.index,
            level: x.level === "specific" ? "specific" : "general",
            quote: String(x.quote || ""),
            iteration: !!x.iteration,
            place: x.place === "field" ? "field" : x.place === "community" ? "community" : null,
          }))
          .filter((e) => codes.has(e.item)),
      };
    } catch (e) {
      if (attempt >= 1) throw new Error(`第 ${lesson.index} 课时证据解析失败：${e.message}`);
    }
  }
}

const lessonList = (ls) => [...ls].sort((a, b) => a - b).join("、");
const clipQuote = (q) => {
  const t = String(q || "").replace(/\s+/g, " ").trim();
  return t.length > 40 ? `${t.slice(0, 40)}…` : t;
};
const pictureRef = (p) => `图片【${p.name}】（${p.kind}）`;
const exampleOf = (e) => `第 ${e.lesson} 课时${e.picture ? pictureRef(e.picture) : ""}：「${clipQuote(e.quote)}」`;

// Item reason: which 课时 had specific / general / no evidence, an example
// quote, the rule, and -- when points were lost -- the 不足.
function itemReason(item, r, mine, lessonCount, pts) {
  const all = Array.from({ length: lessonCount }, (_, i) => i + 1);
  const none = all.filter((l) => !r.spec.includes(l) && !r.gen.includes(l));
  const parts = [];
  if (r.field && r.field.length) parts.push(`第 ${lessonList(r.field)} 课时有真实场域学习`);
  if (r.comm && r.comm.length) parts.push(`第 ${lessonList(r.comm)} 课时有社区人员或资源进入课堂`);
  if (r.spec.length) {
    const ex = mine.find((e) => e.level === "specific");
    parts.push(`第 ${lessonList(r.spec)} 课时有具体证据（如${exampleOf(ex)}）`);
  }
  // Evidence read from uploaded pictures is named, so the teacher can see
  // which 学习单/作品/照片 counted.
  const pics = mine.filter((e) => e.picture);
  if (pics.length) {
    const names = [...new Set(pics.map((e) => `【${e.picture.name}】`))];
    const shown = names.slice(0, 3).join("、") + (names.length > 3 ? ` 等 ${names.length} 张` : "");
    const lessons = lessonList(new Set(pics.map((e) => e.lesson)));
    const other = pics.find((e) => e !== mine.find((m) => m.level === "specific"));
    parts.push(
      `其中第 ${lessons} 课时的证据来自上传的图片（${shown}）` + (other ? `，如${exampleOf(other)}` : "")
    );
  }
  if (r.gen.length) parts.push(`第 ${lessonList(r.gen)} 课时仅有概括描述`);
  if (r.spec.length || r.gen.length) {
    if (none.length) parts.push(`第 ${lessonList(none)} 课时未见相关证据`);
  } else {
    parts.push("各课时均未见相关实施证据");
  }
  let text = `${r.band}：${parts.join("；")}。评分规则：${RULE_TEXT[item.kind]}。`;
  if (pts < item.max) {
    const shortfall = none.length && none.length < lessonCount
      ? `第 ${lessonList(none)} 课时未记录与该要点相关的具体做法`
      : !r.spec.length && !r.gen.length
        ? "实施记录与支撑材料中未见与该要点相关的具体做法"
        : r.gen.length
          ? `第 ${lessonList(r.gen)} 课时只有概括描述，缺少具体经过`
          : "相关证据可在更多课时中体现";
    text += `不足：${shortfall}。`;
  }
  return text;
}

// Turns verified evidence into the score's dimensionScores / totalScore
// (same shape reconcileScore produces).
function scoreEvidence({ standardContent, items, evidence, lessons, levelFor }) {
  const lessonCount = lessons.length;
  const ctx = {
    lessonCount,
    covered: lessons.filter((l) => l.hasContent).length,
    chain: { hi: 10, lo: 8 },
    iteration: false,
  };
  const textOf = new Map(lessons.map((l) => [l.index, norm(l.text)]));
  const rawOf = new Map(lessons.map((l) => [l.index, l.text]));
  const verified = evidence
    .filter((e) => quoteFound(textOf.get(e.lesson), e.quote))
    .map((e) => ({ ...e, picture: pictureOf(rawOf.get(e.lesson), e.quote) }));
  // Revision evidence (反思与修订) also shows the 探究链条 iterated.
  const reviseCodes = new Set(items.filter((it) => /反思与修订|修订/.test(it.name)).map((it) => it.code));
  ctx.iteration = verified.some((e) => reviseCodes.has(e.item) && (e.level === "specific" || e.iteration));

  const scored = items.map((it) => {
    const mine = verified.filter((e) => e.item === it.code);
    const r = judge(it.kind, mine, it.kind === "chain" ? { ...ctx, chain: chainThresholds(it.criterion) } : ctx);
    const pts = half(it.max * r.pct);
    return { ...it, pts, band: r.band, rationale: itemReason(it, r, mine, lessonCount, pts) };
  });

  const round1 = (n) => Math.round(n * 10) / 10;
  const dimensionScores = standardContent.dimensions.map((d, di) => {
    const mine = scored.filter((s) => s.dim === di);
    const score = round1(Math.min(mine.reduce((a, s) => a + s.pts, 0), Number(d.weight)));
    const strong = mine.filter((s) => s.band === "示范").map((s) => s.code);
    const weak = mine.filter((s) => s.band !== "示范").map((s) => s.code);
    const rationale =
      `依据 ${lessonCount} 个课时的实施记录与支撑材料逐项统计：` +
      [strong.length && `${strong.join("、")} 达到示范`, weak.length && `${weak.join("、")} 未达示范`].filter(Boolean).join("，") +
      "。";
    return {
      name: d.name,
      weight: d.weight,
      score,
      level: levelFor(d, score) || "",
      rationale,
      items: mine.map((s) => ({ name: s.name, max: s.max, score: s.pts, rationale: s.rationale })),
    };
  });
  return {
    dimensionScores,
    totalScore: round1(dimensionScores.reduce((a, d) => a + d.score, 0)),
    claimed: evidence.length,
    verified: verified.length,
  };
}

// The whole step: parts from planContext.buildExecutionParts, the standard,
// and helpers from aiPlanEvaluation. `chat` is injectable for tests.
async function scoreByEvidence({ standardContent, parts, itemsOf, levelFor, chat = llmClient.llmChat }) {
  const items = standardItems(standardContent, itemsOf);
  if (!items) return null;
  const system = evidenceSystemPrompt(items);
  const withContent = parts.lessons.filter((l) => l.hasContent);
  const found = await mapLimit(withContent, LESSON_CONCURRENCY, (lesson) =>
    findLessonEvidence({ system, head: parts.head, lesson, items, chat })
  );
  const evidence = found.flatMap((f) => f.evidence);
  const result = scoreEvidence({ standardContent, items, evidence, lessons: parts.lessons, levelFor });
  return { ...result, model: (found[0] && found[0].model) || null };
}

module.exports = { scoreByEvidence, scoreEvidence, standardItems, judge, kindOf, chainThresholds, quoteFound, pictureOf, RULE_TEXT };
