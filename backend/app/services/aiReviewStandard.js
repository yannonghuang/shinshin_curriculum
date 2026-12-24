// AI 点评标准: a single scoring rubric synthesized from everything in
// 学习资源库, generated once and then reused verbatim when AI-scoring every
// plan -- so two plans are always judged against the same yardstick, instead
// of each AI review improvising its own criteria from whatever it happens to
// retrieve for that one plan.
//
// Input comes from the knowledge tree (knowledgeTree.js#buildContext): every
// evaluation standard already present anywhere in the library (rubric
// items of the sources' contents inventories) verbatim as anchors, then the
// rest of the library verbatim, most relevant to building a scoring standard
// first (embedding similarity), until the budget is spent (`fill`). What
// was used is stored on the standard (`retrieval`) and shown on its page.
//
// Experts/admins can then override the AI's standard (checkRevision/
// saveRevision below): every override is checked -- structurally, and by the
// AI against the same materials -- and saved as a new version attributed to
// its operator, together with the cautions they saw and chose to accept.
const crypto = require("crypto");
const db = require("../models");
const authConfig = require("../config/auth.config");
const AiReviewStandard = db.aiReviewStandard;
const llmClient = require("./llmClient");
const knowledgeTree = require("./knowledgeTree");
const { parseLlmJson } = require("./llmJson");
const { kindConfig } = require("./aiKinds");

const MATERIAL_BUDGET = 60000;

// What the material is retrieved for (embedding similarity ranks by it). 使用指南 (the system's own
// usage docs) is excluded by buildContext's default -- it documents how to
// use the app, not what makes a good 乡土课程.
// Plan scope only: the standard judges the 计划 (课程设计方案 incl.
// 分课时设计), not the 实施记录 -- see aiPlanEvaluation.js.
const STANDARD_SUBJECT = "为乡土课程设计方案（含分课时设计）制定统一的点评评分标准（评分维度、权重、评分要点、等级描述）";
const REVISION_CHECK_SUBJECT = "审核对乡土课程点评评分标准的人工修订是否有资料依据";

// AI 实施点评标准: built only from the 实施质量评价指标体系 topic (see
// aiKinds.js#sourceThemes), whose own indicator system is the skeleton --
// dimensions and weights kept exactly, its 示范/合格/萌芽 anchors folded
// into each dimension's 评分要点, its 合格线/等级/降级/附加维度 rules into
// the 评分说明. Same JSON shape as the design standard, so the editor,
// checks, export and scoring all work unchanged.
const EXECUTION_STANDARD_SUBJECT = "为已实施的乡土课程（依据课程实施记录与支撑材料）制定统一的实施质量点评评分标准";

const EXECUTION_SYSTEM_PROMPT =
  "你是乡土课程实施评价专家。下面是从「学习资源库」的「实施质量评价指标体系」主题中检索出的材料原文。" +
  "请据此制定一套统一的「乡土课程 AI 实施点评评分标准」，用于依据教师的课程实施记录（各课时的实施记录与支撑材料，并对照课程设计方案中的目标）" +
  "对已实施的乡土课程进行一致的打分与点评；标准只针对实施质量，不评价课程设计方案本身的写作质量。\n" +
  "要求：\n" +
  "1. 必须以材料中的实施质量评价指标体系为骨架：沿用其评分维度、维度名称、各维度分值，满分 100；不得增删、合并或改名维度，不得调整分值；\n" +
  "2. 每个维度给出：name（材料中的维度名称）、weight（该维度分值）、description（该维度的核心问题）、" +
  "criteria（逐条列出该维度下的全部分项指标，每条写成「分项编号 名称（分值）：评价要点；示范：…；合格：…；萌芽：…；证据来源：…」，锚点描述尽量用原文）、" +
  "levels（4个等级：优秀/良好/合格/待改进，每级给出分数区间 range 与判定描述 descriptor；区间从 0 起连续覆盖到该维度分值，" +
  "「合格」的下限必须等于材料中该维度的合格线；判定描述依据各分项的示范/合格/萌芽锚点概括）；\n" +
  "3. 每个维度的 basis 用一句话说明依据了材料的哪一部分；全文不得提及任何人名、主讲人或专家；\n" +
  "4. scoringNotes 必须包含（尽量用原文）：总分等级判定；降级/预警项；附加维度「教师反思质量」的判定方法" +
  "（先判断方向一致性，再评示范/合格/萌芽），并说明它单独标注、不计入 100 分；" +
  "以及证据要求：只有实施记录与支撑材料中的内容才算实施证据，课程设计方案中的计划只用于对照目标，不能当作已实施的证据；信息缺失按无证据处理；\n" +
  "5. overview 用 2-3 句话说明评价对象、核心理念与评价方式。\n" +
  "严格以 JSON 格式回复，不要包含其他文字或代码块标记：" +
  '{"title": "...", "overview": "...", "totalScore": 100, "dimensions": [{"name": "...", "weight": 30, "description": "...", ' +
  '"basis": "...", "criteria": ["..."], "levels": [{"label": "优秀", "range": "26-30", "descriptor": "..."}]}], "scoringNotes": ["..."]}';

// Per kind: what retrieval is for, which topics it may draw from, and the
// generation prompt.
const kindSetup = (kind) => {
  const cfg = kindConfig(kind);
  return kind === "execution"
    ? { cfg, subject: EXECUTION_STANDARD_SUBJECT, systemPrompt: EXECUTION_SYSTEM_PROMPT, onlyThemes: cfg.sourceThemes }
    : { cfg, subject: STANDARD_SUBJECT, systemPrompt: SYSTEM_PROMPT, onlyThemes: null };
};

const SYSTEM_PROMPT =
  "你是乡土课程教学评价专家。下面是从「学习资源库」中检索出的材料：首先是资料中已有的评价/评分标准原文（如有），" +
  "然后是其他相关资料的原文（及其余主题的概要）。请分析、综合这些材料所体现的乡土课程理念、设计要求与优秀实践，制定一套统一的「乡土课程 AI 点评评分标准」，" +
  "用于对所有教师提交的乡土课程设计方案（含分课时设计）进行一致的点评与打分；标准只针对课程设计本身，不涉及课时实施记录。\n" +
  "要求：\n" +
  "1. 资料中已有针对课程设计的评估标准时，必须以它为骨架：沿用其评分维度与权重，把其等级描述细化为下面要求的四级，" +
  "只有在其他资料有明确依据时才增补或调整维度，并在 basis 中说明调整依据；其他类型的评价标准（如学生发展评价）用于充实评分要点；\n" +
  "2. 满分 100 分，划分为 4-7 个评分维度，各维度 weight（分值）之和必须等于 100；\n" +
  "3. 每个维度给出：name（名称）、weight（分值）、description（该维度考察什么，1-2句）、" +
  "criteria（3-5条具体、可观察的评分要点）、levels（4个等级：优秀/良好/合格/待改进，每级给出分数区间 range 与判定描述 descriptor）；\n" +
  "4. 标准必须来源于材料：尽量引用或提炼材料中的理念与要求，不要编造材料中没有依据的内容；" +
  "每个维度的 basis 字段用一句话说明它依据了哪份资料的哪部分内容；全文不得提及任何人名、主讲人或专家；\n" +
  "5. 标准需通用于不同乡土主题、年级与地区，避免只适用于某一个具体主题；\n" +
  "6. scoringNotes 给出 3-5 条跨维度的评分说明（如扣分原则、证据要求、如何处理信息缺失）。\n" +
  "严格以 JSON 格式回复，不要包含其他文字或代码块标记：" +
  '{"title": "...", "overview": "...", "totalScore": 100, "dimensions": [{"name": "...", "weight": 20, "description": "...", ' +
  '"basis": "...", "criteria": ["..."], "levels": [{"label": "优秀", "range": "18-20", "descriptor": "..."}]}], "scoringNotes": ["..."]}';

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const strList = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

// One canonical shape for both the AI's JSON and a human override coming in
// from the editor -- so checks, the signature in signCheck, and rendering
// all see exactly the same structure regardless of who produced it.
function normalizeContent(raw, kind = "design") {
  const src = raw || {};
  return {
    title: str(src.title) || kindConfig(kind).defaultTitle,
    overview: str(src.overview),
    totalScore: 100,
    dimensions: (Array.isArray(src.dimensions) ? src.dimensions : []).map((d) => ({
      name: str(d && d.name),
      weight: Number(d && d.weight) || 0,
      description: str(d && d.description),
      basis: str(d && d.basis),
      criteria: strList(d && d.criteria),
      levels: (Array.isArray(d && d.levels) ? d.levels : []).map((lv) => ({
        label: str(lv && lv.label),
        range: str(lv && lv.range),
        descriptor: str(lv && lv.descriptor),
      })),
    })),
    scoringNotes: strList(src.scoringNotes),
  };
}

const parseJsonReply = parseLlmJson;

function parseStandard(raw, kind) {
  const content = normalizeContent(parseJsonReply(raw), kind);
  if (content.dimensions.length === 0) throw new Error("评分标准缺少评分维度");
  return content;
}

// "18-20" / "18～20" / "18至20" / "20" -> { min, max }; null if unparsable.
function parseRange(range) {
  const m = str(range).match(/^(\d+(?:\.\d+)?)\s*(?:[-–—~～至到]\s*(\d+(?:\.\d+)?))?\s*分?$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] !== undefined ? Number(m[2]) : a;
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

// Deterministic, no-LLM checks on a standard's internal consistency. Only
// 'error' items block saving (a standard nothing can be scored against);
// everything else is a caution the operator may knowingly override.
function checkStructure(content) {
  const issues = [];
  const add = (level, dimension, message) => issues.push({ level, dimension: dimension || null, message });

  if (content.dimensions.length === 0) {
    add("error", null, "评分标准至少需要一个评分维度。");
    return issues;
  }

  const total = content.dimensions.reduce((sum, d) => sum + d.weight, 0);
  if (Math.abs(total - content.totalScore) > 1e-6) {
    add("warning", null, `各维度分值之和为 ${total}，与满分 ${content.totalScore} 不一致。`);
  }

  const seen = new Set();
  content.dimensions.forEach((d, i) => {
    const label = d.name || `第 ${i + 1} 个维度`;
    if (!d.name) add("error", label, "维度名称不能为空。");
    else if (seen.has(d.name)) add("warning", label, "维度名称重复。");
    seen.add(d.name);

    if (d.weight <= 0) add("warning", label, "分值应大于 0。");
    if (d.criteria.length === 0) add("warning", label, "没有评分要点，评分时缺少可观察的依据。");
    if (d.levels.length === 0) {
      add("warning", label, "没有等级描述。");
      return;
    }

    const ranges = [];
    d.levels.forEach((lv) => {
      const r = parseRange(lv.range);
      if (!r) add("warning", label, `等级「${lv.label || "未命名"}」的分数区间「${lv.range}」无法识别。`);
      else ranges.push(r);
    });
    if (ranges.length !== d.levels.length) return;

    ranges.sort((a, b) => a.min - b.min);
    if (ranges[0].min !== 0) add("warning", label, `最低等级应从 0 分起，目前从 ${ranges[0].min} 分起。`);
    const top = ranges[ranges.length - 1].max;
    if (top !== d.weight) add("warning", label, `最高等级上限为 ${top} 分，与该维度分值 ${d.weight} 不一致。`);
    for (let k = 1; k < ranges.length; k += 1) {
      const prev = ranges[k - 1];
      const cur = ranges[k];
      if (cur.min <= prev.max) add("warning", label, `分数区间 ${prev.min}-${prev.max} 与 ${cur.min}-${cur.max} 重叠。`);
      else if (cur.min > prev.max + 1) add("warning", label, `分数区间 ${prev.min}-${prev.max} 与 ${cur.min}-${cur.max} 之间有断档。`);
    }
  });

  return issues;
}

const CHECK_SYSTEM_PROMPT =
  "你是乡土课程教学评价专家，负责审核专家/管理员对「乡土课程 AI 点评评分标准」所做的人工修订。" +
  "你将看到：学习资源库材料摘要、修订前的标准、修订后的标准。\n" +
  "请逐项找出修订前后发生变化的地方（维度增删、分值调整、评分要点、等级描述、评分说明等），" +
  "并判断每项变化是否有学习资源库材料作为依据。只针对以下情况给出提醒：\n" +
  "1. 变化在材料中找不到依据，或与材料体现的理念、要求相矛盾（「超出资料依据」）；\n" +
  "2. 变化导致标准内部不一致（例如评分要点与等级描述脱节、某维度权重明显失衡、与其他维度重复）；\n" +
  "3. 变化可能导致对不同主题、年级、地区的课程评分不公平或难以一致执行。\n" +
  "有材料依据、合理的修订无需提醒。severity 取 high（与材料明显矛盾或严重影响评分）、medium（缺乏依据）、low（建议性）。" +
  "message 需说明理由，并尽量指出材料中相关的理念或要求。全文不得提及任何人名、主讲人或专家。\n" +
  "严格以 JSON 格式回复，不要包含其他文字或代码块标记：" +
  '{"summary": "一句话总体评价", "items": [{"dimension": "相关维度名称或“整体”", "severity": "medium", "change": "发生了什么变化", "message": "提醒内容"}]}';

// The AI half of a revision check: compares the override against the version
// it was edited from, in light of the same 学习资源库 materials the standard
// was synthesized from, and flags changes that lack a basis in them.
async function checkAgainstMaterials(baseContent, content, kind) {
  const { text } = await knowledgeTree.buildContext({
    subject: REVISION_CHECK_SUBJECT,
    anchorKinds: ["rubric"],
    budget: MATERIAL_BUDGET,
    redact: true,
    fill: true,
    onlyThemes: kindSetup(kind).onlyThemes,
  });
  const userContent =
    `学习资源库材料：\n\n${text || "（学习资源库暂无材料内容）"}\n\n` +
    `修订前的标准：\n${JSON.stringify(baseContent)}\n\n` +
    `修订后的标准：\n${JSON.stringify(content)}`;

  const result = await llmClient.llmChat({
    systemPrompt: CHECK_SYSTEM_PROMPT,
    messages: [{ role: "user", content: userContent }],
    maxTokens: 2048,
    temperature: 0.2,
  });

  const parsed = parseJsonReply(result.text);
  const severities = ["high", "medium", "low"];
  return {
    summary: str(parsed.summary),
    model: result.model,
    items: (Array.isArray(parsed.items) ? parsed.items : []).map((it) => ({
      dimension: str(it && it.dimension),
      severity: severities.includes(it && it.severity) ? it.severity : "medium",
      change: str(it && it.change),
      message: str(it && it.message),
    })),
  };
}

// Binds a check result to the exact content + base version it was run on, so
// #saveRevision can trust the cautions the editor sends back (and store them
// as "what the operator was warned about") without paying for a second LLM
// call -- any edit after the check, or a tampered cautions payload, fails
// verification and the check simply re-runs server-side.
function signCheck(content, baseId, cautions) {
  return crypto
    .createHmac("sha256", authConfig.secret)
    .update(JSON.stringify({ content, baseId: Number(baseId), cautions }))
    .digest("hex");
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 422;
  return err;
}

// `kind`, when given, must match the base's -- a revision never crosses
// from one kind's standard to the other's.
async function findBase(baseId, kind) {
  const base = await AiReviewStandard.findByPk(baseId);
  if (!base || (kind && base.kind !== kind)) throw badRequest("找不到作为修订基础的标准版本。");
  return base;
}

async function checkRevision({ content: rawContent, baseId, kind }) {
  const base = await findBase(baseId, kind);
  const content = normalizeContent(rawContent, base.kind);
  const structural = checkStructure(content);
  // Structurally unusable -- nothing meaningful for the AI to judge yet.
  const ai = structural.some((i) => i.level === "error")
    ? null
    : await checkAgainstMaterials(normalizeContent(base.content, base.kind), content, base.kind);
  const cautions = { structural, ai };
  return { content, cautions, signature: signCheck(content, base.id, cautions) };
}

async function saveRevision({ content: rawContent, baseId, changeNote, cautions, signature, userId, kind }) {
  const base = await findBase(baseId, kind);
  const content = normalizeContent(rawContent, base.kind);

  let checked = cautions;
  if (!cautions || !signature || signCheck(content, base.id, cautions) !== signature) {
    ({ cautions: checked } = await checkRevision({ content, baseId: base.id }));
  }
  const blocking = checked.structural.filter((i) => i.level === "error");
  if (blocking.length > 0) throw badRequest(blocking.map((i) => i.message).join(" "));

  const row = await AiReviewStandard.create({
    kind: base.kind,
    content,
    source: "human",
    baseId: base.id,
    changeNote: str(changeNote) || null,
    cautions: checked,
    sourceTopicIds: base.sourceTopicIds,
    aiModel: null,
    createdBy: userId,
  });
  return getStandard(row.id);
}

async function generateStandardInner(kind, userId) {
  const { cfg, subject, systemPrompt, onlyThemes } = kindSetup(kind);
  const { text, provenance } = await knowledgeTree.buildContext({
    subject,
    anchorKinds: ["rubric"],
    budget: MATERIAL_BUDGET,
    redact: true,
    fill: true,
    onlyThemes,
  });
  if (!text) {
    throw new Error(
      onlyThemes
        ? `学习资源库中未找到「${onlyThemes.join("」「")}」主题的材料内容，无法生成${cfg.standardName}。`
        : "学习资源库中暂无可用于生成评分标准的材料内容。"
    );
  }

  const result = await llmClient.llmChat({
    systemPrompt,
    messages: [{ role: "user", content: `学习资源库材料：\n\n${text}` }],
    maxTokens: 4096,
    temperature: 0.2,
  });

  let content;
  try {
    content = parseStandard(result.text, kind);
  } catch (e) {
    throw new Error(`AI 返回的评分标准格式无效：${e.message}`);
  }

  return AiReviewStandard.create({
    kind,
    content,
    sourceTopicIds: provenance.topicIds,
    retrieval: provenance,
    aiModel: result.model,
    createdBy: userId || null,
  });
}

// One generation at a time per kind, process-wide: each kind's standard is a
// single global artifact, so a second click while one is running just joins
// the in-flight run instead of paying for a duplicate LLM call. lastError is
// surfaced by getStatus so the page can show why a background run failed.
const inFlight = new Map();
const lastError = new Map();

function startGeneration(userId, kind = "design") {
  kindConfig(kind);
  if (inFlight.has(kind)) return inFlight.get(kind);
  lastError.delete(kind);
  const run = generateStandardInner(kind, userId)
    .catch((e) => {
      lastError.set(kind, e.message);
      console.error(`${kindConfig(kind).standardName}生成失败:`, e.message);
      return null;
    })
    .finally(() => {
      inFlight.delete(kind);
    });
  inFlight.set(kind, run);
  return run;
}

// An AI version is presented as purely synthesized from 学习资源库 -- whoever
// clicked 生成/重新生成 is kept for audit only and never sent to the page. A
// human revision, by contrast, is attributed to its operator.
function present(row) {
  if (!row) return null;
  const { createdBy, Creator, ...rest } = row.get({ plain: true });
  if (rest.source === "human") {
    rest.operator = Creator ? { id: Creator.id, name: Creator.chineseName || Creator.username } : null;
  }
  return rest;
}

const creatorInclude = { model: db.user, as: "Creator", attributes: ["id", "username", "chineseName"], required: false };

// The active standard of a kind: its newest version (null if none yet).
async function getLatestStandard(kind = "design") {
  return present(await AiReviewStandard.findOne({ where: { kind }, include: [creatorInclude], order: [["id", "DESC"]] }));
}

async function getStandard(id) {
  return present(await AiReviewStandard.findByPk(id, { include: [creatorInclude] }));
}

// History list for the version picker -- metadata only, no content.
async function listVersions(kind = "design") {
  const rows = await AiReviewStandard.findAll({
    where: { kind },
    attributes: ["id", "kind", "source", "baseId", "changeNote", "aiModel", "createdBy", "createdAt"],
    include: [creatorInclude],
    order: [["id", "DESC"]],
  });
  return rows.map(present);
}

function getStatus(kind = "design") {
  return { generating: inFlight.has(kind), lastError: lastError.get(kind) || null };
}

module.exports = {
  startGeneration,
  getLatestStandard,
  getStandard,
  listVersions,
  getStatus,
  checkRevision,
  saveRevision,
  checkStructure,
  normalizeContent,
};
