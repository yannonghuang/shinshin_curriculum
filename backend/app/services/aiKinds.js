// The two kinds of AI 打分/点评:
//   design    -- AI 设计点评标准 / AI 设计打分加点评: the 计划 (课程设计方案
//                incl. 分课时设计); reviews filed under 计划整体点评.
//   execution -- AI 实施点评标准 / AI 实施打分加点评: the 实施 (every 课时's
//                实施记录 and 支撑材料, against the design's objectives);
//                reviews filed under 实施整体点评. Its standard is built only
//                from the 学习资源库 topic(s) named in sourceThemes.
// Each kind has its own standard versions (ai_review_standards.kind), scores
// (ai_plan_scores.kind) and batch.
const KINDS = {
  design: {
    kind: "design",
    label: "设计",
    standardName: "AI 设计点评标准",
    scoreReviewName: "AI 设计打分加点评",
    defaultTitle: "乡土课程 AI 设计点评评分标准",
    reviewSectionKey: null, // 计划整体点评
    sourceThemes: null, // the whole library
  },
  execution: {
    kind: "execution",
    label: "实施",
    standardName: "AI 实施点评标准",
    scoreReviewName: "AI 实施打分加点评",
    defaultTitle: "乡土课程 AI 实施点评评分标准",
    reviewSectionKey: "IMPLEMENTATION_OVERALL", // 实施整体点评
    sourceThemes: ["实施质量评价指标体系"],
  },
};

function kindConfig(kind = "design") {
  const cfg = KINDS[kind];
  if (!cfg) throw new Error(`未知的 AI 点评类型：${kind}`);
  return cfg;
}

module.exports = { KINDS, kindConfig, AI_KINDS: Object.keys(KINDS) };
