// AI plan evaluation -- the single source of truth for AI 打分 and AI 点评.
// A plan has one current AI evaluation (a score and a review of its current
// content under the standard in effect, see currentEvaluations), and the
// only way to produce either is ensureEvaluation, used by both 请AI点评
// (review.controller.js#createAiReview) and the AI 打分加点评 batch
// (aiScoreAndReview.js): it produces just what's missing, in ONE LLM turn,
// and nothing when the evaluation is already current.
//
// Two kinds (aiKinds.js), each with its own standard, score and review:
//   design    -- the 计划 (课程设计方案 incl. 分课时设计); review filed under
//                计划整体点评 (sectionKey null). The 目标一致性与完整性核查
//                (planConsistency.js) is always done inside that same turn
//                rather than as a call of its own.
//   execution -- the 实施 (every 课时's 实施记录 and 支撑材料, with the
//                design's objectives to judge 目标对应 against); review filed
//                under 实施整体点评 (IMPLEMENTATION_OVERALL). Needs its
//                standard for the review too -- there is no fallback.
// The point of one turn is token economics: the content and the standard are
// sent once per plan and kind, whatever is asked of it.
//
// The 实施 score is the exception: it's worked out from per-课时 evidence
// (executionEvidence.js -- one small call per 课时, reasoning off, scored in
// code), and the one turn then adds the 总评, the 教师反思质量 bonus and the
// review against that score.
//
// The one exception to "one turn": 请AI点评 (knowledgeTool, see
// evaluatePlan) may pull reference material from 学习资源库 over extra tool
// rounds, as it always could -- same prompt, same check, same output.
//
// Every prompt is assembled from the rule blocks below, so a score or review
// reads the same whichever combination produced it.
const db = require("../models");
const llmClient = require("./llmClient");
const aiUsage = require("./aiUsage");
const agentLoop = require("./agentLoop");
const { searchKnowledgeTree, searchKnowledgeBaseToolDef } = require("./knowledgeRetrieve");
const { MANUAL_CATEGORY } = require("../constants/materialCategories");
const planContext = require("./planContext");
const planConsistency = require("./planConsistency");
const { parseLlmJson, JSON_QUOTE_RULE } = require("./llmJson");
const { kindConfig } = require("./aiKinds");
const executionEvidence = require("./executionEvidence");

const Review = db.review;
const AiPlanScore = db.aiPlanScore;
const Artifact = db.artifact;

const JSON_MARKER = "<<<JSON>>>";
const REVIEW_MARKER = "<<<REVIEW>>>";

// ---- Rule blocks ----

// Scoring: the plan's own content (plus the in-turn consistency check) is
// the only evidence -- a scoring turn never sees review history or an
// earlier score, so a score reflects the plan itself rather than a previous
// opinion of it.
// Graded, not all-or-nothing: a score sits anywhere in [0, max] by how fully
// the evidence meets the criterion. Where the standard gives a 评分要点 its
// own points ("1.1 情感安全与表达（8分）", see itemsOf), each one is scored
// and the dimension is their sum (reconcileScore) -- one number per
// dimension, picked from the top of a level's band, gave too many full marks.
const SCORING_RULES =
  "1. 只依据评分标准中的评分要点与等级描述打分，不要引入标准以外的评判依据；\n" +
  "2. 只依据课程材料中实际呈现的内容，信息缺失的部分按标准中的评分说明处理，不要臆测；\n" +
  "3. 评分要点标有分值的维度（如「1.1 情感安全与表达（8分）」），须在该维度的 items 中按评分要点的顺序逐项打分：每项依次给出 name（评分要点编号与名称）、rationale（一句话，引用具体证据说明得分依据）、shortfall（不足：对照该项的示范描述，指出缺少或不够充分的具体做法或证据；每一项都要先认真查找不足，只有示范描述的每一点都有具体证据时才写「无」）和 score（0 到该项分值之间，以 0.5 分为最小单位；shortfall 与 score 必须一致：shortfall 不是「无」时不得给满分，未给满分时 shortfall 必须写明扣分的具体原因、不得写「无」）；维度分数由各项相加得出。评分要点未标分值的维度，不写 items，直接给出维度 score（0 到该维度分值之间，可含一位小数）；\n" +
  "4. 分数按证据的充分程度连续取值，不要只给 0 分或满分，也不要默认取某个等级区间的最高分：达到示范水平且证据具体充分，约得该项（或该维度）分值的 85%–100%；合格水平约 60%–84%；萌芽水平或证据零星约 20%–59%；完全没有相关证据得 0 分。只有当示范描述的每一点都有具体证据（最好出现在多个课时或环节中）时才给满分，证据只出现在个别地方或较笼统时应相应扣分；\n" +
  "5. level 填写该维度等级描述中与维度分数相符的等级名称；\n" +
  "6. 维度的 rationale 用 1-3 句话概括该维度的打分理由，引用课程中的具体内容作为证据；维度未得满分时，须指出主要的扣分原因；\n" +
  "7. summary 用 2-4 句话总结该课程的主要优点与最需要改进之处；\n" +
  "dimensions 必须与评分标准的维度一一对应、顺序一致、名称一致。全文不得提及任何人名。\n";

const SCORING_CONSISTENCY_RULE =
  "8. 目标一致性与完整性核查发现的问题（未落实的总体目标、无对应的课时目标、未填写的目标或课时等），必须在评分标准中与学习目标、课程设计或其一致性/完整性相关的维度中体现为扣分，并在该维度的 rationale 中具体指出；" +
  "存在此类问题时 summary 也须提及。核查结果一致且完整时，不因此扣分。\n";

// Review: every AI 点评 is written against the AI 点评标准 in effect -- the
// same rubric AI 打分 scores with -- and stays qualitative (no score or
// level in the text; that's the score's job). The theme/locality part is
// the angle a generic rubric can't cover: specific to *this* plan's theme,
// grade and locality (buildBasicInfoLines' 学校/地区 line).
const REVIEW_SECTIONS =
  "【对照评分标准的点评】（主）：按评分标准的维度顺序逐一点评，每个维度以维度名称作小标题，依据该维度的评分要点与等级描述，指出课程材料中的具体亮点与不足（引用课程中的具体内容作为证据），并给出可操作的改进建议。材料中未涉及的维度简要说明缺失即可，不要臆测。正文中不要给出分数或等级。\n" +
  "【主题与本地特色相关建议】（次，2-3条要点）：结合本课程的具体主题、年级与学校/地区，给出只针对这个主题和这个地方才成立的建议——例如可利用的本地资源、这个主题特有的风险或机会、适合本地实际的案例或调整。避免泛泛而谈、换成任何主题都适用的内容。\n";

// Fallback only for when no AI 点评标准 has been generated yet, so a
// teacher's own 请AI点评 still works on a fresh install -- theme/locality
// first, generic methodology capped (human 专家 own that part).
const FALLBACK_REVIEW_SECTIONS =
  "【主题与本地特色相关建议】（主，约占篇幅的三分之二）：结合本课程的具体主题、年级与学校/地区，给出只针对这个主题和这个地方才成立的观察——例如可利用的本地资源、这个主题特有的风险或机会、适合本地实际的案例或调整建议。避免泛泛而谈、换成任何主题都适用的内容。\n" +
  "【通用教学方法提示】（次，1-2条要点即可）：如有明显的通用教学方法（目标达成、内容设计、可操作性等）问题再简要提及，这部分通常由人类专家把关，此处从简。\n";

const CONSISTENCY_REVIEW_SECTION =
  "【目标一致性与完整性】：依据本次核查结论，逐条指出未在任何课时落实的总体目标（建议在哪个课时补充落实）、在总体目标中找不到对应的课时目标（建议补入总体目标或调整该课时目标）、以及未填写的目标或课时，并给出具体修改建议；" +
  "目标一致且完整时，用一两句话确认即可。这部分控制在 300 字以内，不计入上面的字数要求。\n";

// With a score in the same turn, retrieved material must not leak into it:
// the score is the standard applied to the plan's own content, comparable
// across plans only if nothing else feeds it.
const KNOWLEDGE_TOOL_SCORE_RULE = "检索到的参考资料只能用于点评中的主题与本地特色建议，不得作为打分依据。\n";

const KNOWLEDGE_TOOL_HINT =
  "如果需要参考共享学习材料库中与该课程主题或所在地区相关的资料（例如同主题的其他课程案例、专家讲解等）来支撑你的点评，可以调用 search_knowledge_base 工具查询；不需要参考资料时无需调用。\n";

const REVIEW_RULES = "评判只依据评分标准与课程材料，不要引入标准以外的评判依据；全文不得提及任何人名。\n";

// ---- 实施 (execution) rule blocks ----
// The evidence is what was actually done: 实施记录 and 支撑材料. The design
// is there only for its objectives (目标对应) -- a plan of what would be done
// is not evidence that it was.
const EXECUTION_EVIDENCE_RULE =
  "实施证据只能来自各课时的实施记录与支撑材料；课程设计方案只用于对照课程目标（如目标对应性），其中计划要做的内容不能当作已实施的证据。某课时没有实施记录或支撑材料，即视为该课时无实施证据。" +
  "在线实施记录中用〔设计原文〕…〔/设计原文〕标出的文字，是系统比对出的、与设计方案高度重合的内容（照抄的计划），不能作为实施证据；记录中其余内容及支撑材料照常计入。" +
  "引用「已上传图片的内容识读」作证据时，写明课时与图片名称及类别（如「第 3 课时图片【学习单1.jpg】（学习单）中某同学写道：……」），让教师知道依据的是哪张图片。\n";

// Evidence is judged against each item's own 示范 description and 证据来源
// in the standard: where it lists 教师观察/课堂描述, a teacher's concrete
// description counts. Teachers were never asked to record students' own
// words, so their absence isn't penalized beyond what the standard says --
// it's raised as a suggestion in the review instead.
const EXECUTION_EVIDENCE_STRENGTH_RULE =
  "证据类型以评分标准为准：每个评分要点按其示范描述与「证据来源」判断，证据来源中列有教师观察、课堂描述、教师描述的，教师对课堂中具体发生的事（谁做了什么、产出了什么）的描述即可作为证据；不得要求评分标准没有要求的证据类型（如学生原话、学生个案），也不得因缺少这类证据扣分，除非该要点的示范描述本身要求。只有空泛的结论（如「效果良好」「学生收获很大」）而没有任何具体内容时，才视为证据不足。" +
  "支撑材料（上传的文件）与在线实施记录同等计为实施证据：文件中的文字内容（任务单、学生作品、报告、主持词等）按其内容计分；文件名、说明及图片数量（如「包含 9 张图片」）表明已上传的过程照片、作品照片，按证据来源中列出的照片/视频/学生作品等计入，可证明相应活动确已开展、作品确已产出（没有识读内容的照片无法读取画面，不要臆测其内容）；「已上传图片的内容识读」给出了部分图片的画面与手写内容：学习单、学生作品的手写内容是学生本人所写，按学生层面的具体证据计；课堂照片的画面描述可证明活动确已开展。\n";

const EXECUTION_WARNING_RULE = "评分说明中的降级/预警项若被触发，须在 summary 中明确指出（各维度分数仍按标准评定）；\n";
const BONUS_RULE =
  "在 bonus 中单独评定附加维度「教师反思质量」（满分 5 分，单独计分、不计入 100 分）：按评分说明中附加维度的判定方法，先判断方向是否一致，再评深度，依次给出 level（示范/合格/萌芽）、rationale（引用教师反思中的具体内容说明理由）、shortfall（不足，规则与评分要点相同）和 score：示范 3–5 分，合格 1–2.5 分，萌芽 0 分（方向错位或未见教师反思即为萌芽），以 0.5 分为最小单位。summary 中不再写教师反思质量。\n";
const EXECUTION_SCORING_RULES =
  "8. " + EXECUTION_EVIDENCE_RULE + "9. " + EXECUTION_EVIDENCE_STRENGTH_RULE + "10. " + EXECUTION_WARNING_RULE + "11. " + BONUS_RULE;

// When the 实施 score was worked out from per-课时 evidence
// (executionEvidence.js), this turn only adds the 总评 and the bonus -- and
// the review, if asked -- against that score.
const EVIDENCE_SCORED_RULES =
  "课程材料前附有系统依据各课时实施证据逐项统计得出的「AI 打分结果」，各评分要点的分数已定，不要修改，也不要重新打分。要求：\n" +
  "1. summary：用 2-3 句话总结本课程实施的整体水平与主要不足，与打分结果一致；\n" +
  "2. " + EXECUTION_EVIDENCE_RULE + "3. " + EXECUTION_WARNING_RULE + "4. " + BONUS_RULE;

const EXECUTION_REVIEW_SECTIONS =
  "【对照评分标准的点评】（主）：按评分标准的维度顺序逐一点评，每个维度以维度名称作小标题，依据该维度的评分要点与等级描述，指出实施记录与支撑材料中的具体亮点与不足（引用实施中的具体内容作为证据），并给出下一轮实施可操作的改进建议。缺少证据的维度说明缺少哪些证据、建议如何采集，不要臆测；可以建议教师今后在实施记录中补充学生的原话、具体个案与作品，作为改进建议提出，不作为批评。正文中不要给出分数或等级。\n" +
  "【教师反思质量】：按评分说明中附加维度的方法，说明教师反思是否对照了倡导维度（SEL、PBL探究、目标对应、融合等）、是否结合具体学生表现分析、是否提出了与理念一致的调整方向，并给出 1-2 条提升反思的具体建议。\n" +
  "【主题与本地特色相关建议】（次，1-2条要点）：结合本课程的具体主题、年级与学校/地区，给出只针对这个主题和这个地方才成立的实施建议。\n";
const FALLBACK_REVIEW_RULES = "全文不得提及任何人名。\n";

// The standard as readable text for the prompt -- the parts a reviewer or
// scorer judges by (dimensions, 评分要点, 等级描述, 评分说明); `basis`
// (which materials each dimension was derived from) is left out, it's
// provenance, not a criterion.
function standardText(standard) {
  const c = standard.content;
  const lines = [`评分标准（版本 #${standard.id}）：${c.title || ""}`];
  if (c.overview) lines.push(c.overview);
  c.dimensions.forEach((d, i) => {
    lines.push(`\n维度${i + 1}：${d.name}（${d.weight} 分）${d.description ? `——${d.description}` : ""}`);
    (d.criteria || []).forEach((cr) => lines.push(`- 评分要点：${cr}`));
    (d.levels || []).forEach((lv) => lines.push(`- ${lv.label}（${lv.range}）：${lv.descriptor}`));
  });
  if ((c.scoringNotes || []).length) {
    lines.push("\n评分说明：");
    c.scoringNotes.forEach((n) => lines.push(`- ${n}`));
  }
  return lines.join("\n");
}

function scoreText(score) {
  const lines = [`【AI 打分结果】总分 ${score.totalScore}`];
  (score.dimensionScores || []).forEach((d) => {
    lines.push(`- ${d.name}（${d.score}/${d.weight}，${d.level}）：${d.rationale}`);
    (d.items || []).forEach((it) => lines.push(`  - ${it.name}（${it.score}/${it.max}）：${it.rationale}`));
  });
  if (score.bonus && score.bonusScore != null) {
    lines.push(`附加维度：${score.bonus.name}（${score.bonusScore}/${score.bonus.max || 5}，${score.bonus.level || ""}，不计入总分）：${score.bonus.rationale || ""}`);
  }
  if (score.summary) lines.push(`总评：${score.summary}`);
  return lines.join("\n");
}

// ---- The single source of truth ----
//
// A plan has exactly one *current* AI evaluation: the score and the
// plan-scope AI review for its current content version under the standard
// in effect (for a review, the standard it was written against; null for a
// fallback review on an install with no standard). Where several rows
// qualify -- duplicates from before this was enforced -- the newest wins;
// the rest, and every row of older content or an older standard, are
// history. Every path that produces AI output goes through ensureEvaluation
// below, and every reader asks currentEvaluations, so the button (请AI点评)
// and the AI 打分加点评 batch can't diverge.

const Op = db.Sequelize.Op;
const timeOf = (d) => (d ? new Date(d).getTime() : null);

const planIncludes = [
  { model: db.templateVersion, as: "PlanTemplateVersion" },
  { model: db.templateVersion, as: "ExecutionTemplateVersion" },
  { model: db.user, as: "Teacher", include: [{ model: db.school, as: "School" }] },
];

// Loads a plan with everything an evaluation turn needs.
const loadPlan = (planId) => db.plan.findByPk(planId, { include: planIncludes });

// Map planId -> { score, review } (each the row or null) for the given
// plans (each needs `id` and `contentVersionAt`) under `standard` (null:
// no standard yet -- then no score can be current, and only a fallback
// review is).
async function currentEvaluations(plans, standard, kind = "design") {
  const out = new Map(plans.map((p) => [Number(p.id), { score: null, review: null }]));
  if (plans.length === 0) return out;
  const planIds = plans.map((p) => p.id);
  const standardId = standard ? standard.id : null;
  const { reviewSectionKey } = kindConfig(kind);
  const [scores, reviews] = await Promise.all([
    standard
      ? AiPlanScore.findAll({ where: { planId: { [Op.in]: planIds }, kind, standardId }, order: [["id", "DESC"]] })
      : [],
    Review.findAll({
      where: { planId: { [Op.in]: planIds }, reviewerType: "ai", sectionKey: reviewSectionKey, lessonIndex: null, standardId },
      order: [["id", "DESC"]],
    }),
  ]);
  const versionOf = new Map(plans.map((p) => [Number(p.id), timeOf(p.contentVersionAt)]));
  const isCurrent = (row) => timeOf(row.planVersionAt) === versionOf.get(Number(row.planId));
  scores.forEach((s) => {
    const e = out.get(Number(s.planId));
    if (!e.score && isCurrent(s)) e.score = s;
  });
  reviews.forEach((r) => {
    const e = out.get(Number(r.planId));
    if (!e.review && isCurrent(r)) e.review = r;
  });
  return out;
}

async function currentEvaluation(plan, standard, kind) {
  return (await currentEvaluations([plan], standard, kind)).get(Number(plan.id));
}

// One evaluation per plan at a time, process-wide: the button and the batch
// (or two clicks) asking for the same plan at once would otherwise each
// produce their own copy. A waiter re-checks once the in-flight one is done
// and finds it current.
const inFlight = new Map();

async function withPlanLock(planId, kind, fn) {
  const key = `${kind}:${Number(planId)}`;
  while (inFlight.has(key)) {
    try {
      await inFlight.get(key);
    } catch (e) {
      // The holder's failure is the holder's to report.
    }
  }
  const p = fn();
  inFlight.set(key, p);
  try {
    return await p;
  } finally {
    if (inFlight.get(key) === p) inFlight.delete(key);
  }
}

// Brings a plan's current evaluation up to date: produces only what's
// missing (score and/or review, in one turn -- see evaluatePlan) and
// nothing when both are current. Returns { score, review, generated }:
// the current pair after the call, and whether an LLM turn ran. The score
// is only ever produced under a standard. `want` narrows what's ensured
// ({ score, review }, both by default); the rest of `opts` goes to
// evaluatePlan (seenByTeacher, userId, knowledgeTool).
async function ensureEvaluation(plan, { standard, kind = "design", want = { score: true, review: true }, ...opts }) {
  kindConfig(kind);
  if (kind === "execution" && !standard) throw new Error("尚未制定 AI 实施点评标准，请先在「AI 实施点评标准」中生成。");
  return withPlanLock(plan.id, kind, async () => {
    const cur = await currentEvaluation(plan, standard, kind);
    const score = !!want.score && !!standard && !cur.score;
    const review = !!want.review && !cur.review;
    if (!score && !review) return { ...cur, generated: false };
    const made = await evaluatePlan(plan, { ...opts, kind, score, review, standard, givenScore: cur.score });
    return { score: made.score || cur.score, review: made.review || cur.review, generated: true };
  });
}

// ---- Replacing the previous evaluation ----
//
// A new score or review *replaces* the plan's previous one(s): they're
// deleted in the same transaction the new row is written in, so a plan
// never carries more than its current AI score and AI review. The one
// exception is an old AI review with a 欣欣小助手 discussion (a chat
// conversation scoped "review:<id>" with messages) -- the teacher may have
// read and discussed it, so it's kept, as history, rather than pulling the
// thread out from under them (same rule as the
// 20261002000000-ai-evaluation-dedup migration).

async function pruneOldScores(planId, kind, keepId, transaction) {
  await AiPlanScore.destroy({ where: { planId, kind, id: { [Op.ne]: keepId } }, transaction });
}

async function pruneOldReviews(planId, sectionKey, keepId, transaction) {
  const old = await Review.findAll({
    where: { planId, reviewerType: "ai", sectionKey, lessonIndex: null, id: { [Op.ne]: keepId } },
    attributes: ["id"],
    transaction,
  });
  if (old.length === 0) return;
  const keys = old.map((r) => `review:${r.id}`);
  const discussed = await db.chatConversation.findAll({
    where: { scopeKey: { [Op.in]: keys } },
    include: [{ model: db.chatMessage, as: "Messages", attributes: ["id"], required: true }],
    attributes: ["scopeKey"],
    transaction,
  });
  const keepKeys = new Set(discussed.map((c) => c.scopeKey));
  const deleteIds = old.map((r) => r.id).filter((id) => !keepKeys.has(`review:${id}`));
  if (deleteIds.length === 0) return;
  await Review.destroy({ where: { id: { [Op.in]: deleteIds } }, transaction });
  // Their (message-less) conversations would otherwise point at nothing.
  await db.chatConversation.destroy({
    where: { scopeKey: { [Op.in]: deleteIds.map((id) => `review:${id}`) } },
    transaction,
  });
}

// ---- The turn ----

const round1 = (n) => Math.round(n * 10) / 10;
const clampTo = (n, max) => Math.min(Math.max(n, 0), max);

// A dimension's 评分要点 with their own points -- "1.1 情感安全与表达（8分）：
// 评价要点：…" -> { name: "1.1 情感安全与表达", max: 8 } -- or null unless
// every one of them has points and they add up to the dimension's weight
// (then the dimension is scored per item, see SCORING_RULES).
function itemsOf(dimension) {
  const criteria = dimension.criteria || [];
  if (criteria.length === 0) return null;
  const items = criteria.map((c) => {
    const head = String(c).split(/[：:]/)[0];
    const m = head.match(/^(.*?)[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]\s*$/);
    return m ? { name: m[1].trim(), max: Number(m[2]) } : null;
  });
  if (items.some((it) => !it)) return null;
  const sum = items.reduce((a, it) => a + it.max, 0);
  return Math.abs(sum - Number(dimension.weight)) < 0.01 ? items : null;
}

// The level whose band ("26-30") the score falls in -- the highest band
// starting at or below it, so a score between two integer bands (25.5)
// lands in the lower one. Null when the bands can't be read.
function levelFor(dimension, score) {
  const bands = (dimension.levels || [])
    .map((lv) => {
      const m = String(lv.range || "").match(/(\d+(?:\.\d+)?)\s*[-–~～至]\s*(\d+(?:\.\d+)?)/);
      return m ? { label: lv.label, low: Number(m[1]) } : null;
    })
    .filter(Boolean);
  if (bands.length === 0) return null;
  const hit = bands.filter((b) => b.low <= score).sort((a, b) => b.low - a.low)[0];
  return hit ? hit.label : null;
}

// Maps the model's per-dimension output back onto the standard's own
// dimensions (by name, falling back to position) and clamps each score to
// [0, weight]. An itemized dimension's score is the sum of its items (each
// clamped to its own points), falling back to the model's dimension score
// only if it left the items out; the level is read off the dimension's
// bands. The total is always computed here, never taken from the model.
const MISSING_SHORTFALL = "AI 未说明具体扣分原因。";

// 附加维度「教师反思质量」 (实施 only): scored out of BONUS_MAX beside the
// 100. The score is kept inside its level's band (示范 3-5, 合格 1-2.5,
// 萌芽 0), and a deduction carries its 不足 the same way an item does.
const BONUS_NAME = "教师反思质量";
const BONUS_MAX = 5;
const BONUS_BANDS = { 示范: [3, 5], 合格: [1, 2.5], 萌芽: [0, 0] };

function joinShortfall(rationale, shortfall) {
  return shortfall ? `${rationale}${rationale && !/[。.!！]$/.test(rationale) ? "。" : ""}不足：${shortfall}` : rationale;
}

function reconcileBonus(given) {
  if (!given || typeof given !== "object") return { bonusScore: null, bonus: null };
  const rawLevel = String(given.level || "");
  const level = Object.keys(BONUS_BANDS).find((l) => rawLevel.includes(l)) || null;
  let score = Number(given.score);
  if (!Number.isFinite(score) && !level) return { bonusScore: null, bonus: null };
  if (!Number.isFinite(score)) score = BONUS_BANDS[level][0];
  score = Math.round(clampTo(score, BONUS_MAX) * 2) / 2;
  if (level) score = Math.min(Math.max(score, BONUS_BANDS[level][0]), BONUS_BANDS[level][1]);
  const shortfall = String(given.shortfall || "").trim().replace(/^不足[:：]\s*/, "");
  const hasShortfall = shortfall && !/^(无|没有|暂无)[。.]?$/.test(shortfall);
  if (hasShortfall && score >= BONUS_MAX) score = BONUS_MAX - 0.5;
  const shown = hasShortfall ? shortfall : score < BONUS_MAX ? MISSING_SHORTFALL : "";
  return {
    bonusScore: score,
    bonus: { name: BONUS_NAME, max: BONUS_MAX, level, rationale: joinShortfall(String(given.rationale || "").trim(), shown) },
  };
}

function reconcileScore(standardContent, parsed) {
  const given = Array.isArray(parsed.dimensions) ? parsed.dimensions : [];
  const dimensionScores = standardContent.dimensions.map((d, i) => {
    const hit = given.find((g) => g && g.name === d.name) || given[i];
    if (!hit) throw new Error(`缺少维度「${d.name}」的评分`);
    const expected = itemsOf(d);
    const givenItems = Array.isArray(hit.items) ? hit.items : [];
    let items = null;
    let score;
    if (expected && givenItems.length > 0) {
      items = expected.map((it, k) => {
        const g = givenItems.find((x) => x && String(x.name || "").startsWith(it.name.split(/\s/)[0])) || givenItems[k] || {};
        const raw = Number(g.score);
        let itemScore = Number.isFinite(raw) ? round1(clampTo(raw, it.max)) : 0;
        // The model states each item's shortfall before scoring it; a real
        // shortfall rules out full marks, and is shown after the rationale.
        const shortfall = String(g.shortfall || "").trim().replace(/^不足[:：]\s*/, "");
        const hasShortfall = shortfall && !/^(无|没有|暂无)[。.]?$/.test(shortfall);
        if (hasShortfall && itemScore >= it.max) itemScore = round1(Math.max(0, it.max - 0.5));
        const rationale = String(g.rationale || "").trim();
        // A deduction is never left silent: points lost without a stated
        // shortfall (the model wrote 「无」 but docked anyway) say so.
        const shown = hasShortfall ? shortfall : itemScore < it.max ? MISSING_SHORTFALL : "";
        return {
          name: it.name,
          max: it.max,
          score: itemScore,
          rationale: shown ? `${rationale}${rationale && !/[。.!！]$/.test(rationale) ? "。" : ""}不足：${shown}` : rationale,
        };
      });
      score = round1(clampTo(items.reduce((a, it) => a + it.score, 0), d.weight));
    } else {
      const raw = Number(hit.score);
      if (!Number.isFinite(raw)) throw new Error(`维度「${d.name}」的分数无效`);
      score = round1(clampTo(raw, d.weight));
    }
    return {
      name: d.name,
      weight: d.weight,
      score,
      level: levelFor(d, score) || String(hit.level || "").trim(),
      rationale: String(hit.rationale || "").trim(),
      ...(items ? { items } : {}),
    };
  });
  const totalScore = round1(dimensionScores.reduce((sum, d) => sum + d.score, 0));
  return { dimensionScores, totalScore, summary: String(parsed.summary || "").trim() };
}

// Tasks are numbered in the order they appear, so the prompt reads the same
// shape whether it asks for one, two or three of them.
function buildSystemPrompt({ kind = "design", score, review, std, consistency, givenScore, withHistory, knowledgeTool, evidenceScored }) {
  const execution = kind === "execution";
  const tasks = [];
  if (consistency) tasks.push("目标一致性与完整性核查");
  if (evidenceScored) tasks.push("总评与附加维度评定");
  else if (score) tasks.push("逐维度打分");
  if (review) tasks.push("文字点评");
  const numerals = ["一", "二", "三"];
  const heading = (name) => `【${numerals[tasks.indexOf(name)]}、${name}】`;

  const parts = [
    execution
      ? `你是乡土课程实施评价专家。请严格依据给定的「乡土课程 AI 实施点评评分标准」，对给出的乡土课程的实施情况（各课时的实施记录与支撑材料，并对照课程设计方案中的目标）在同一次回复中完成：${tasks.join("、")}。\n${EXECUTION_EVIDENCE_RULE}`
      : `你是乡土课程评价专家。${std ? "请严格依据给定的「乡土课程 AI 点评评分标准」，" : "请"}对给出的乡土课程设计方案（含分课时设计）在同一次回复中完成：${tasks.join("、")}。\n`,
  ];
  // The findings are always written out as JSON first, even when only a
  // review is asked for: a check the model only "does in its head" was
  // measurably laxer (missed uncovered objectives a written-out one caught),
  // and writing it first makes the check identical in every mode. Not
  // stored -- it's the scaffold the score and the review build on.
  if (consistency) {
    parts.push(
      `${heading("目标一致性与完整性核查")}\n${planConsistency.INSTRUCTIONS}` +
        "核查结论写入 JSON 的 consistency，只列出问题：uncovered（未在任何课时中落实的总体目标，引用原文）、orphans（在总体目标中找不到对应的课时目标，写成“第N课时：目标原文”）、otherIssues（最多 3 条）；没有问题的项为空数组。" +
        `${[score && "打分", review && "点评"].filter(Boolean).join("与")}必须以该核查结论为准。\n`
    );
  }
  if (evidenceScored) {
    parts.push(`${heading("总评与附加维度评定")}${EVIDENCE_SCORED_RULES}`);
  } else if (score) {
    parts.push(
      `${heading("逐维度打分")}要求：\n${SCORING_RULES}${consistency ? SCORING_CONSISTENCY_RULE : ""}${execution ? EXECUTION_SCORING_RULES : ""}`
    );
  }
  if (review) {
    const lines = [
      `${heading("文字点评")}用中文，${std ? "400-800" : "200-500"}字，使用如下标题分部分撰写：\n` +
        (execution ? EXECUTION_REVIEW_SECTIONS : std ? REVIEW_SECTIONS : FALLBACK_REVIEW_SECTIONS) +
        (consistency ? CONSISTENCY_REVIEW_SECTION : ""),
    ];
    if (score && !evidenceScored) lines.push("点评对各维度优劣的判断必须与本次打分一致。\n");
    if (givenScore) {
      lines.push(
        "课程材料前附有该课程依据同一评分标准完成的「AI 打分结果」，点评对各维度优劣的判断应与之保持一致，可引用其打分理由作为线索，但仍须引用课程中的具体内容作为证据；正文中不要复述分数或等级。\n"
      );
    }
    if (withHistory) lines.push("课程材料末尾附有此前的点评记录，请参考、避免重复此前已提出的意见，并可在此基础上继续深入。\n");
    lines.push(std ? REVIEW_RULES : FALLBACK_REVIEW_RULES);
    if (knowledgeTool) lines.push(KNOWLEDGE_TOOL_HINT);
    if (knowledgeTool && score) lines.push(KNOWLEDGE_TOOL_SCORE_RULE);
    parts.push(lines.join(""));
  }

  const format = ["输出格式：严格按以下格式输出，不要使用代码块标记，不要有其他文字：", ""];
  if (score || consistency) {
    const fields = [];
    if (consistency) fields.push('"consistency": {"uncovered": ["..."], "orphans": ["第1课时：..."], "otherIssues": ["..."]}');
    if (evidenceScored) {
      fields.push(`"summary": "...", "bonus": {"name": "${BONUS_NAME}", "level": "合格", "rationale": "...", "shortfall": "...", "score": 2}`);
    } else if (score) {
      fields.push(
        '"dimensions": [{"name": "...", "items": [{"name": "1.1 ...", "rationale": "...", "shortfall": "...", "score": 5.5}], "level": "良好", "score": 21.5, "rationale": "..."}], "summary": "..."'
      );
      if (execution) fields.push(`"bonus": {"name": "${BONUS_NAME}", "level": "合格", "rationale": "...", "shortfall": "...", "score": 2}`);
    }
    format.push(JSON_MARKER);
    format.push(`{${fields.join(", ")}}`);
    format.push(JSON_QUOTE_RULE);
  }
  if (review) {
    format.push(REVIEW_MARKER);
    format.push("（点评正文）");
  }
  parts.push(format.join("\n"));
  return parts.join("\n");
}

// The JSON part (consistency findings and/or the score) comes first, the
// review after REVIEW_MARKER. Only the score is read out of the JSON.
function parseReply(text, { score, review }) {
  const raw = (text || "").trim();
  const reviewAt = raw.indexOf(REVIEW_MARKER);
  const out = {};
  if (score) {
    const end = reviewAt >= 0 ? reviewAt : raw.length;
    const jsonPart = raw
      .slice(0, end)
      .replace(JSON_MARKER, "")
      .trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, "")
      .trim();
    out.parsed = parseLlmJson(jsonPart);
  }
  if (review) {
    // A review-only reply that skipped the marker is still just the review.
    // (With a JSON part in front, though, the marker is what separates them.)
    if (reviewAt < 0 && raw.includes(JSON_MARKER)) throw new Error("AI 回复缺少点评部分");
    out.review = (reviewAt >= 0 ? raw.slice(reviewAt + REVIEW_MARKER.length) : raw.replace(JSON_MARKER, "")).trim();
    if (!out.review) throw new Error("AI 回复的点评内容为空");
  }
  return out;
}

// One LLM turn -> an AiPlanScore and/or an AI Review, both stamped with the
// same content version and standard, written together only once the whole
// reply parses (a malformed reply leaves neither half).
//
// `plan` must be loaded with PlanTemplateVersion, ExecutionTemplateVersion
// and Teacher->School (see loadPlan). Options:
//   score        -- produce an AI 打分 (requires `standard`)
//   review       -- produce an AI 点评
//   standard     -- the AI 点评标准 to judge by; null only for a fallback
//                   review on an install with no standard yet
//   seenByTeacher, userId -- stored on the review / score rows
//   givenScore   -- the plan's current score, for a review-only turn to
//                   agree with (ensureEvaluation passes it)
//   knowledgeTool -- let the review search 学习资源库 over extra tool rounds
//                   (请AI点评); batches leave it off to stay at one call per
//                   plan. With a score in the same turn, retrieved material
//                   is barred from the score (KNOWLEDGE_TOOL_SCORE_RULE).
// A review-only turn is handed the plan's current score, if any, so the two
// agree, plus the review history (not new opinions to score by, but what a
// review shouldn't just repeat). A turn that scores sees neither.
async function evaluatePlan(
  plan,
  {
    kind = "design",
    score = false,
    review = false,
    standard,
    seenByTeacher = false,
    userId = null,
    knowledgeTool = false,
    givenScore: given = null,
  }
) {
  if (!score && !review) throw new Error("evaluatePlan: nothing to do");
  const execution = kind === "execution";
  const cfg = kindConfig(kind);
  const useTool = knowledgeTool && review;
  if ((score || execution) && !standard) throw new Error(`尚未制定 ${cfg.standardName}，请先在「${cfg.standardName}」中生成。`);
  let contentText;
  if (execution) {
    // The 实施: the design (for its objectives) plus every 课时's 实施记录
    // and 支撑材料.
    contentText = await planContext.buildWholePlanContentText(plan);
  } else {
    // The 计划 only: the online design form incl. 分课时设计, or -- for an
    // upload-mode plan -- its uploaded design files.
    const artifacts = plan.planFormData ? [] : await Artifact.findAll({ where: { planId: plan.id, lessonIndex: null } });
    contentText = await planContext.buildPlanContentText(plan, null, artifacts);
  }

  // 实施 score: worked out from per-课时 evidence first (executionEvidence.js)
  // -- null when the standard's dimensions aren't all itemized, then the
  // model scores as for a design.
  const evidenceScore =
    execution && score
      ? await aiUsage.runForPlan(plan.id, async () =>
          executionEvidence.scoreByEvidence({
            standardContent: standard.content,
            parts: await planContext.buildExecutionParts(plan),
            itemsOf,
            levelFor,
          })
        )
      : null;

  const reviewOnly = review && !score;
  const givenScore = evidenceScore || (reviewOnly ? given : null);
  const history = reviewOnly ? await planContext.buildReviewHistoryText(plan.id) : "";
  // The 目标一致性与完整性核查 is about the design itself.
  const consistency = execution ? null : planConsistency.inputText(plan);

  const preamble = [standard && standardText(standard), givenScore && scoreText(givenScore), consistency].filter(Boolean);
  const userContent = `${preamble.length ? `${preamble.join("\n\n")}\n\n` : ""}课程材料：\n${contentText}${history}`;

  // Real replies run past their own 字 targets once markdown is counted, and
  // a truncated review is a stored, permanent artifact -- so generous.
  const maxTokens = evidenceScore
    ? 1024 + (review ? 2560 : 0)
    : (consistency ? 512 : 0) + (score ? (standard.content.dimensions.some(itemsOf) ? 4096 : 2048) + (execution ? 512 : 0) : 0) + (review ? (standard ? 2560 : 1536) + (consistency ? 768 : 0) : 0);

  const request = {
    systemPrompt: buildSystemPrompt({
      kind,
      score,
      review,
      std: standard,
      consistency,
      givenScore,
      withHistory: !!history,
      knowledgeTool: useTool,
      evidenceScored: !!evidenceScore,
    }),
    messages: [{ role: "user", content: userContent }],
    maxTokens,
    // The score must be reproducible -- same standard + same content, same
    // score; a review-only turn keeps the review's usual slight variety.
    temperature: score ? 0 : 0.3,
  };
  const callModel = () => aiUsage.runForPlan(plan.id, () =>
    useTool
      ? agentLoop.runAgentLoop({
          ...request,
          tools: [searchKnowledgeBaseToolDef],
          // Knowledge-tree retrieval (see knowledgeRetrieve.js#searchKnowledgeTree).
          // A review is pedagogical, so 使用指南 (system usage docs) is left
          // out, and it must not attribute anything to a named person -- no
          // 主讲人, and person names stripped from source titles.
          executors: {
            search_knowledge_base: (args) =>
              searchKnowledgeTree(args.query, { excludeCategories: [MANUAL_CATEGORY], includeTopicMeta: false, redact: true }),
          },
        })
      : llmClient.llmChat(request)
  );

  // A malformed reply (broken JSON the repair can't fix, a missing marker)
  // gets one more try before the plan is reported as failed.
  let result = await callModel();
  let parsedReply;
  try {
    parsedReply = parseReply(result.text, { score, review });
  } catch (e) {
    console.warn(
      `AI 打分/点评：课程 #${plan.id} 回复解析失败（${e.message}），重试一次。回复开头：${JSON.stringify(String(result.text || "").slice(0, 300))}`
    );
    result = await callModel();
    parsedReply = parseReply(result.text, { score, review });
  }
  const scoreFields = evidenceScore
    ? {
        dimensionScores: evidenceScore.dimensionScores,
        totalScore: evidenceScore.totalScore,
        summary: String(parsedReply.parsed.summary || "").trim(),
        ...reconcileBonus(parsedReply.parsed.bonus),
      }
    : score
    ? { ...reconcileScore(standard.content, parsedReply.parsed), ...(execution ? reconcileBonus(parsedReply.parsed.bonus) : {}) }
    : null;

  return db.sequelize.transaction(async (transaction) => {
    const out = { score: null, review: null };
    if (scoreFields) {
      out.score = await AiPlanScore.create(
        {
          planId: plan.id,
          kind,
          standardId: standard.id,
          ...scoreFields,
          aiModel: result.model,
          planVersionAt: plan.contentVersionAt,
          createdBy: userId || null,
        },
        { transaction }
      );
      await pruneOldScores(plan.id, kind, out.score.id, transaction);
    }
    if (review) {
      out.review = await Review.create(
        {
          planId: plan.id,
          lessonIndex: null,
          reviewerType: "ai",
          reviewerId: null,
          sectionKey: cfg.reviewSectionKey, // 计划整体点评 / 实施整体点评
          score: null,
          content: parsedReply.review,
          aiModel: result.model,
          planVersionAt: plan.contentVersionAt,
          standardId: standard ? standard.id : null,
          teacherSeenAt: seenByTeacher ? new Date() : null,
        },
        { transaction }
      );
      await pruneOldReviews(plan.id, cfg.reviewSectionKey, out.review.id, transaction);
    }
    return out;
  });
}

// Callers go through ensureEvaluation; evaluatePlan (unconditional) stays
// internal so nothing can write around the single source of truth.
module.exports = {
  ensureEvaluation,
  // exported for tests
  reconcileScore,
  reconcileBonus,
  levelFor,
  buildSystemPrompt,
  MISSING_SHORTFALL,
  itemsOf,
  currentEvaluations,
  loadPlan,
  standardText,
};
