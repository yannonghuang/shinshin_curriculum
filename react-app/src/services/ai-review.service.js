import http from "../http-common";
import authHeader, { backgroundAuthHeader } from "./auth-header";

// kind: "design" (AI 设计点评标准 / AI 设计打分加点评, under /ai-review) or
// "execution" (AI 实施点评标准 / AI 实施打分加点评, under /ai-review/execution).
// Every method takes the kind as its last argument, defaulting to design.
const base = (kind) => (kind === "execution" ? "/ai-review/execution" : "/ai-review");

class AiReviewDataService {
  // { standard: <newest AI 点评标准 or null>, generating, lastError }
  // background: a timer-driven poll -- see auth-header.js#backgroundAuthHeader.
  getStandard({ background } = {}, kind) {
    return http.get(`${base(kind)}/standard`, { headers: background ? backgroundAuthHeader() : authHeader() });
  }

  // Starts a background (re)generation from 学习资源库 -- poll getStandard()
  // until `generating` is false.
  generateStandard(kind) {
    return http.post(`${base(kind)}/standard/generate`, {}, { headers: authHeader() });
  }

  listVersions(kind) {
    return http.get(`${base(kind)}/standard/versions`, { headers: authHeader() });
  }

  getVersion(id, kind) {
    return http.get(`${base(kind)}/standard/versions/${id}`, { headers: authHeader() });
  }

  // That version as a Word document (.docx bytes).
  exportVersion(id, kind) {
    return http.get(`${base(kind)}/standard/versions/${id}/export`, { headers: authHeader(), responseType: "arraybuffer" });
  }

  // { content, cautions: { structural, ai }, signature } for a pending
  // override -- pass cautions+signature back to saveRevision unchanged.
  checkRevision(content, baseId, kind) {
    return http.post(`${base(kind)}/standard/check`, { content, baseId }, { headers: authHeader() });
  }

  // AI 打分加点评 (experts read, admins run): { plans: [...submitted plans
  // with their current AI score/review and needsScore/needsReview], job,
  // standard }
  getScoreReview({ background } = {}, kind) {
    return http.get(`${base(kind)}/score-review`, { headers: background ? backgroundAuthHeader() : authHeader() });
  }

  // Starts the background AI 打分加点评 batch over `planIds` (the plans the
  // page shows) -- poll getScoreReview() while job.running.
  runScoreReview(planIds, kind) {
    return http.post(`${base(kind)}/score-review/run`, { planIds }, { headers: authHeader() });
  }

  saveRevision({ content, baseId, changeNote, cautions, signature }, kind) {
    return http.post(
      `${base(kind)}/standard/revisions`,
      { content, baseId, changeNote, cautions, signature },
      { headers: authHeader() }
    );
  }
}

export default new AiReviewDataService();
