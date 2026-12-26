import React from "react";
import { tr } from "../i18n";

// A dimension's 评分要点 scores, when the standard gave each 要点 its own
// points and the AI scored them one by one (backend
// aiPlanEvaluation.js#reconcileScore stores them as dimension.items).
// Renders nothing for a dimension scored as a whole.
const AiScoreItems = ({ items }) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <ul className="mb-1 pl-3 small">
      {items.map((it) => (
        <li key={it.name}>
          <b>
            {it.name}{tr("（")}{it.score}/{it.max}{tr("）")}
          </b>
          {it.rationale && <>{tr("：")}{it.rationale}</>}
        </li>
      ))}
    </ul>
  );
};

// How an AI score is worked out -- shown under every score breakdown and on
// the AI 设计/实施点评标准 page, so a number never stands without its rule.
// Mirrors SCORING_RULES in backend services/aiPlanEvaluation.js.
export const AI_SCORING_NOTE =
  "打分说明：标准中评分要点标有分值的维度（如「1.1 …（8分）」），AI 逐项打分，维度得分 = 各评分要点得分之和；未标分值的维度直接给出维度得分。" +
  "每一项都按证据的充分程度在 0 到满分之间取值（以 0.5 分为单位）：达到示范水平且证据具体充分约得 85%–100%，合格约 60%–84%，萌芽或证据零星约 20%–59%，完全没有相关证据得 0 分；" +
  "只有示范描述的每一点都有具体证据时才给满分。等级（优秀/良好/合格/待改进）按维度得分所在的分数区间确定。每一项都附有打分理由，未得满分的项会以「不足：」写明扣分原因。";

// 附加维度「教师反思质量」 (AI 实施分数 only): scored out of 5 beside the
// 100. "+ 3 / 5" after a total, and its reason under a breakdown.
export const AiBonusBadge = ({ s }) =>
  s && s.bonusScore != null ? (
    <span className="text-muted small ml-1" title={tr("附加分：教师反思质量（满分 5 分，不计入 100 分）")}>
      + {s.bonusScore} / 5
    </span>
  ) : null;

export const AiBonusDetail = ({ s }) =>
  s && s.bonus && s.bonusScore != null ? (
    <div className="mb-2">
      <b>
        {tr("附加分 · {0}（{1}/5{2}，不计入 100 分）", {
          "0": tr(s.bonus.name || "教师反思质量"),
          "1": s.bonusScore,
          "2": s.bonus.level ? `，${tr(s.bonus.level)}` : "",
        })}
      </b>
      {tr("：")}
      {s.bonus.rationale}
    </div>
  ) : null;

// AI 实施分数 are worked out from per-课时 evidence (backend
// services/executionEvidence.js), not judged item by item by the model.
export const AI_EXECUTION_SCORING_NOTE =
  "打分说明：AI 逐个课时查找每个评分要点的实施证据（实施记录与支撑材料中具体发生的事，并摘录原文；与设计方案高度重合的文字视为计划，不算证据），系统核对摘录确实出自该课时后，按有证据的课时数计分：" +
  "贯穿全程的要点按有证据课时的占比计（≥60% 为示范，30%–59% 为合格，仅有概括描述的课时按半个计）；驱动问题、学科融合、五育等有一处具体证据即达示范；持续探究按有实施内容的课时数与迭代调整；学习空间按真实场域学习与社区资源进课堂的次数；成长类要点要求多个课时、前后半程都有具体证据。" +
  "示范约得该项分值的 85%–100%，合格约 60%–84%，萌芽约 20%–59%，没有证据得 0 分；维度得分 = 各评分要点得分之和，等级按维度得分所在的分数区间确定。每一项都写明哪些课时有证据（附摘录）、哪些没有，未得满分的项以「不足：」写明原因。";

export const AiScoringNote = ({ kind }) => (
  <div className="text-muted small mt-2">{tr(kind === "execution" ? AI_EXECUTION_SCORING_NOTE : AI_SCORING_NOTE)}</div>
);

export default AiScoreItems;
