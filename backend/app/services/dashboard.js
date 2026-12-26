// Dashboard (admins and experts): one row per plan -- every plan, drafts and
// suspended ones included -- with its 完成度 (planCompletion.js), newest
// AI 打分 and expert-review summary. Both the table (GET /api/dashboard)
// and its Excel export (POST /api/dashboard/export) build rows here, so an
// exported cell always matches what the table showed.
const { schoolLabel } = require("./schools");
const ExcelJS = require("exceljs");
const db = require("../models");
const { computeCompletion } = require("./planCompletion");
const aiReviewStandard = require("./aiReviewStandard");

const { Op } = db.Sequelize;
const Plan = db.plan;
const Review = db.review;
const AiPlanScore = db.aiPlanScore;

const UNASSIGNED_SCHOOL_NAME = "未分配学校";
const STATUS_LABELS = { draft: "草稿", submitted: "已提交", reviewed: "已点评" };

// Expert reviews written in 实施's scope show up only under 实施整体点评
// (see review-list.component.js's aggregate scoping); every other expert
// review is visible from 计划整体点评.
const IMPLEMENTATION_SECTION_KEYS = ["IMPLEMENTATION_OVERALL", "EXECUTION_RECORD"];

const round1 = (n) => Math.round(n * 10) / 10;
const timeOf = (d) => (d ? new Date(d).getTime() : null);

// submittedOnly: leave out drafts and suspended plans -- for an expert
// viewer, who doesn't see those anywhere else either (see
// plan.controller.js#findAll's restrictToSubmitted/canViewNonExcellentPlan).
// seedOnly: only plans whose owning teacher is a 种子教师 (users.is_seed) --
// applied here rather than client-side so an expert can narrow by the flag
// without the rows exposing it per teacher (same rule as plan.controller.js).
async function buildRows({ submittedOnly = false, seedOnly = false } = {}) {
  const plans = await Plan.findAll({
    attributes: { exclude: ["segmentVersionAt"] },
    where: submittedOnly ? { status: { [Op.ne]: "draft" }, suspended: false } : undefined,
    include: [
      {
        model: db.user,
        as: "Teacher",
        attributes: ["id", "username", "chineseName"],
        // A `where` makes this an inner join -- exactly the narrowing wanted.
        where: seedOnly ? { isSeed: true } : undefined,
        include: [{ model: db.school, as: "School", attributes: ["code", "name", "address"], required: false }],
      },
    ],
    order: [["id", "DESC"]],
  });
  if (plans.length === 0) return [];
  const planIds = plans.map((p) => p.id);

  // Loaded once and shared -- only a handful of template versions exist,
  // so eager-including schemaJson on every plan would repeat it N times.
  const versionIds = new Set();
  plans.forEach((p) => {
    if (p.planTemplateVersionId) versionIds.add(p.planTemplateVersionId);
    if (p.executionTemplateVersionId) versionIds.add(p.executionTemplateVersionId);
  });
  const [versions, artifactSlots, scoreRows, reviewRows, standard, executionStandard] = await Promise.all([
    db.templateVersion.findAll({ where: { id: { [Op.in]: Array.from(versionIds) } }, attributes: ["id", "schemaJson"] }),
    // One row per (plan, 课时) that has any file -- lessonIndex null is the
    // plan-level 课程设计文件, 1..N that lesson's 支撑材料.
    db.artifact.findAll({
      where: { planId: { [Op.in]: planIds } },
      attributes: ["planId", "lessonIndex"],
      group: ["planId", "lessonIndex"],
      raw: true,
    }),
    AiPlanScore.findAll({ where: { planId: { [Op.in]: planIds } }, order: [["id", "DESC"]] }),
    Review.findAll({
      where: { planId: { [Op.in]: planIds }, reviewerType: { [Op.in]: ["ai", "expert"] }, status: "submitted" },
      attributes: ["planId", "reviewerType", "sectionKey", "score", "createdAt"],
      include: [{ model: db.user, as: "Reviewer", attributes: ["username", "chineseName"], required: false }],
    }),
    aiReviewStandard.getLatestStandard("design"),
    aiReviewStandard.getLatestStandard("execution"),
  ]);

  const schemaById = new Map(versions.map((v) => [Number(v.id), v.schemaJson]));
  const hasDesignArtifact = new Set();
  const materialLessonsByPlan = new Map();
  artifactSlots.forEach((a) => {
    const planId = Number(a.planId);
    if (a.lessonIndex === null) {
      hasDesignArtifact.add(planId);
      return;
    }
    if (!materialLessonsByPlan.has(planId)) materialLessonsByPlan.set(planId, new Set());
    materialLessonsByPlan.get(planId).add(Number(a.lessonIndex));
  });
  // Newest score per plan, per kind (AI 设计分数 / AI 实施分数).
  const latestScore = new Map();
  const latestExecutionScore = new Map();
  scoreRows.forEach((s) => {
    const into = s.kind === "execution" ? latestExecutionScore : latestScore;
    if (!into.has(Number(s.planId))) into.set(Number(s.planId), s);
  });
  const presentScore = (s, std, p) =>
    s
      ? {
          totalScore: Number(s.totalScore),
          dimensionScores: s.dimensionScores,
          summary: s.summary,
          bonusScore: s.bonusScore == null ? null : Number(s.bonusScore),
          bonus: s.bonus || null,
          standardId: s.standardId,
          createdAt: s.createdAt,
          outdatedStandard: !!std && Number(s.standardId) !== Number(std.id),
          contentChanged: timeOf(s.planVersionAt) !== timeOf(p.contentVersionAt),
        }
      : null;
  const reviewsByPlan = new Map();
  reviewRows.forEach((r) => {
    const key = Number(r.planId);
    if (!reviewsByPlan.has(key)) reviewsByPlan.set(key, []);
    reviewsByPlan.get(key).push(r);
  });

  return plans.map((p) => {
    const id = Number(p.id);
    const teacher = p.Teacher;
    const school = teacher && teacher.School;
    const reviews = reviewsByPlan.get(id) || [];
    const isImplementation = (r) => IMPLEMENTATION_SECTION_KEYS.includes(r.sectionKey);
    const expert = reviews.filter((r) => r.reviewerType === "expert");
    const expertScores = expert.map((r) => r.score).filter((v) => v !== null && v !== undefined).map(Number);
    const reviewerNames = Array.from(
      new Set(expert.map((r) => (r.Reviewer ? r.Reviewer.chineseName || r.Reviewer.username : "")).filter(Boolean))
    );
    const lastExpertAt = expert.reduce((max, r) => (timeOf(r.createdAt) > max ? timeOf(r.createdAt) : max), 0);

    return {
      planId: id,
      title: p.title,
      teacherId: p.teacherId,
      teacherName: teacher ? teacher.chineseName || teacher.username : "",
      schoolCode: school ? school.code : null,
      schoolName: school ? schoolLabel(school) : UNASSIGNED_SCHOOL_NAME,
      year: p.year,
      season: p.season,
      grade: p.grade,
      theme: p.theme,
      status: p.status,
      submitted: p.status !== "draft",
      suspended: p.suspended,
      isExcellentCase: p.isExcellentCase,
      aiTokensUsed: Number(p.aiTokensUsed) || 0,
      updatedAt: p.contentVersionAt,
      completion: computeCompletion(p, {
        planSchema: schemaById.get(Number(p.planTemplateVersionId)) || null,
        executionSchema: schemaById.get(Number(p.executionTemplateVersionId)) || null,
        hasDesignArtifact: hasDesignArtifact.has(id),
        materialLessons: materialLessonsByPlan.get(id),
      }),
      aiScore: presentScore(latestScore.get(id), standard, p),
      aiExecutionScore: presentScore(latestExecutionScore.get(id), executionStandard, p),
      // AI已点评 is the design's (计划整体点评); the 实施's own flag beside it.
      aiReviewed: reviews.some((r) => r.reviewerType === "ai" && !isImplementation(r)),
      aiExecutionReviewed: reviews.some((r) => r.reviewerType === "ai" && isImplementation(r)),
      expertExecutionReviewed: expert.some(isImplementation),
      expertReviews: {
        count: expert.length,
        averageScore: expertScores.length ? round1(expertScores.reduce((a, b) => a + b, 0) / expertScores.length) : null,
        reviewers: reviewerNames,
        lastAt: lastExpertAt ? new Date(lastExpertAt) : null,
        // Which 整体点评 view to link to -- see IMPLEMENTATION_SECTION_KEYS.
        scope:
          expert.length > 0 && expert.every((r) => IMPLEMENTATION_SECTION_KEYS.includes(r.sectionKey))
            ? "implementation"
            : "design",
      },
    };
  });
}

const termLabel = (row) => `${row.year}年${row.season || ""}`;
const yesNo = (v) => (v ? "是" : "否");
// Pinned to China time -- the server runs in UTC, but readers don't.
const dateText = (d) => (d ? new Date(d).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }) : "");

// Everything the Excel export can include, in column order. `defaultOn`
// marks the set pre-selected in the export dialog (the table's own columns).
// One line per dimension, followed by its 评分要点 items when it was scored
// per item (aiPlanEvaluation.js#reconcileScore).
const dimensionLines = (score) =>
  (score.dimensionScores || [])
    .map((d) => [`${d.name}：${d.score}/${d.weight}`, ...(d.items || []).map((it) => `  ${it.name}：${it.score}/${it.max}`)].join("\n"))
    .join("\n");

const EXPORT_FIELDS = [
  { key: "teacherName", label: "教师姓名", width: 12, defaultOn: true, value: (r) => r.teacherName },
  { key: "schoolName", label: "学校", width: 28, defaultOn: true, value: (r) => r.schoolName },
  { key: "schoolCode", label: "学校代码", width: 12, value: (r) => r.schoolCode || "" },
  { key: "title", label: "课程名称", width: 30, defaultOn: true, value: (r) => r.title },
  { key: "planUrl", label: "课程链接", width: 40, value: (r, ctx) => (ctx.origin ? `${ctx.origin}/plans/${r.planId}` : "") },
  { key: "term", label: "学期", width: 12, value: termLabel },
  { key: "grade", label: "年级", width: 10, value: (r) => r.grade || "" },
  { key: "theme", label: "乡土主题", width: 16, value: (r) => r.theme || "" },
  { key: "status", label: "状态", width: 8, value: (r) => STATUS_LABELS[r.status] || r.status },
  { key: "submitted", label: "是否提交", width: 8, defaultOn: true, value: (r) => yesNo(r.submitted) },
  { key: "completionGeneral", label: "总体设计完成度(%)", width: 15, defaultOn: true, value: (r) => r.completion.general },
  {
    key: "completionLessonDesign",
    label: "分课时设计完成度(%)",
    width: 17,
    defaultOn: true,
    value: (r) => r.completion.lessonDesign,
  },
  { key: "completionExecution", label: "实施完成度(%)", width: 13, defaultOn: true, value: (r) => r.completion.execution },
  // 实施完成度 = 实施记录 50% + 支撑材料 50%, each averaged over the 课时.
  {
    key: "completionExecutionRecord",
    label: "实施记录填写(%)",
    width: 14,
    value: (r) => (r.completion.executionRecord == null ? "" : r.completion.executionRecord),
  },
  {
    key: "completionExecutionMaterials",
    label: "支撑材料上传(%)",
    width: 14,
    value: (r) => (r.completion.executionMaterials == null ? "" : r.completion.executionMaterials),
  },
  { key: "completionBasic", label: "基本信息(%)", width: 10, value: (r) => r.completion.basic },
  { key: "completionDesign", label: "课程设计(%)", width: 10, value: (r) => r.completion.design },
  { key: "lessonCount", label: "课时数", width: 8, value: (r) => r.completion.lessonCount },
  { key: "aiScore", label: "AI 设计分数", width: 12, defaultOn: true, value: (r) => (r.aiScore ? r.aiScore.totalScore : "") },
  {
    key: "aiDimensions",
    label: "AI 设计各维度得分",
    width: 40,
    value: (r) =>
      r.aiScore ? dimensionLines(r.aiScore) : "",
  },
  { key: "aiSummary", label: "AI 设计打分总结", width: 50, value: (r) => (r.aiScore ? r.aiScore.summary || "" : "") },
  { key: "aiScoredAt", label: "AI 设计打分时间", width: 18, value: (r) => (r.aiScore ? dateText(r.aiScore.createdAt) : "") },
  { key: "aiReviewed", label: "AI 已设计点评", width: 8, value: (r) => yesNo(r.aiReviewed) },
  { key: "aiExecutionScore", label: "AI 实施分数", width: 12, defaultOn: true, value: (r) => (r.aiExecutionScore ? r.aiExecutionScore.totalScore : "") },
  {
    key: "aiExecutionBonus",
    label: "AI 实施附加分（教师反思质量）",
    width: 14,
    defaultOn: true,
    value: (r) => (r.aiExecutionScore && r.aiExecutionScore.bonusScore != null ? r.aiExecutionScore.bonusScore : ""),
  },
  {
    key: "aiExecutionBonusRationale",
    label: "AI 实施附加分理由",
    width: 50,
    value: (r) => {
      const b = r.aiExecutionScore && r.aiExecutionScore.bonus;
      return b ? `${b.level || ""}：${b.rationale || ""}` : "";
    },
  },
  {
    key: "aiExecutionDimensions",
    label: "AI 实施各维度得分",
    width: 40,
    value: (r) =>
      r.aiExecutionScore ? dimensionLines(r.aiExecutionScore) : "",
  },
  { key: "aiExecutionSummary", label: "AI 实施打分总结", width: 50, value: (r) => (r.aiExecutionScore ? r.aiExecutionScore.summary || "" : "") },
  { key: "aiExecutionScoredAt", label: "AI 实施打分时间", width: 18, value: (r) => (r.aiExecutionScore ? dateText(r.aiExecutionScore.createdAt) : "") },
  { key: "aiExecutionReviewed", label: "AI 已实施点评", width: 8, value: (r) => yesNo(r.aiExecutionReviewed) },
  // A plain number (not "12.3万") so the sheet can sum/sort it.
  { key: "aiTokensUsed", label: "AI 用量（tokens）", width: 16, defaultOn: true, value: (r) => r.aiTokensUsed },
  { key: "expertReviewCount", label: "专家点评数", width: 10, defaultOn: true, value: (r) => r.expertReviews.count },
  {
    key: "expertAverageScore",
    label: "专家平均分",
    width: 10,
    value: (r) => (r.expertReviews.averageScore === null ? "" : r.expertReviews.averageScore),
  },
  { key: "expertReviewers", label: "点评专家", width: 20, value: (r) => r.expertReviews.reviewers.join("、") },
  { key: "suspended", label: "已停用", width: 8, value: (r) => yesNo(r.suspended) },
  { key: "isExcellentCase", label: "优秀案例", width: 8, value: (r) => yesNo(r.isExcellentCase) },
  { key: "updatedAt", label: "最近修改", width: 18, value: (r) => dateText(r.updatedAt) },
];

const exportFieldOptions = () => EXPORT_FIELDS.map(({ key, label, defaultOn }) => ({ key, label, defaultOn: !!defaultOn }));

// `planIds` is the table's current filtered + sorted order; `fieldKeys`
// the columns picked in the export dialog (unknown keys ignored).
async function buildWorkbook({ planIds, fieldKeys, origin, submittedOnly }) {
  const rows = await buildRows({ submittedOnly });
  const byId = new Map(rows.map((r) => [r.planId, r]));
  const selected = (Array.isArray(planIds) ? planIds : rows.map((r) => r.planId))
    .map((id) => byId.get(Number(id)))
    .filter(Boolean);
  const wanted = new Set(Array.isArray(fieldKeys) ? fieldKeys : []);
  const fields = EXPORT_FIELDS.filter((f) => wanted.has(f.key));
  if (fields.length === 0) {
    const err = new Error("请至少选择一个导出字段。");
    err.status = 422;
    throw err;
  }

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("乡土课程");
  sheet.columns = fields.map((f) => ({ header: f.label, key: f.key, width: f.width }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const ctx = { origin };
  selected.forEach((r) => {
    const row = sheet.addRow(Object.fromEntries(fields.map((f) => [f.key, f.value(r, ctx)])));
    const urlCell = fields.some((f) => f.key === "planUrl") && row.getCell("planUrl");
    if (urlCell && urlCell.value) urlCell.value = { text: urlCell.value, hyperlink: urlCell.value };
  });
  sheet.eachRow((row) => {
    row.alignment = { vertical: "top", wrapText: true };
  });
  return workbook.xlsx.writeBuffer();
}

module.exports = { buildRows, buildWorkbook, exportFieldOptions };
