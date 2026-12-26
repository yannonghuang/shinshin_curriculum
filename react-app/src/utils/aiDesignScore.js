// AI 设计分数 / AI 实施分数 display helpers (score shape:
// review.controller.js#attachAiScores; kind "design" | "execution").

export const aiScoreLabel = (s) => (s && s.kind === "execution" ? "AI 实施分数" : "AI 设计分数");
export const aiStandardLabel = (s) => (s && s.kind === "execution" ? "AI 实施点评标准" : "AI 设计点评标准");

// "62 / 100" (or just "62" when the standard's 满分 is unknown).
// "62 / 100" (or just "62" when the standard's 满分 is unknown), plus the
// AI 实施分数's 附加分 as " + 3 / 5".
export const aiDesignScoreText = (s) =>
  `${s.totalScore}${s.maxScore ? ` / ${s.maxScore}` : ""}${s.bonusScore != null ? ` + ${s.bonusScore} / 5` : ""}`;
