// AI 点评 (expert/admin only -- see ai-review.routes.js). Generating the
// standard is a single LLM call over the whole 学习资源库 and can outlast a
// reverse proxy's read timeout, so it runs in the background:
// #generateStandard only kicks it off, and the page polls #getStandard until
// `generating` goes false.
const aiReviewStandard = require("../services/aiReviewStandard");
const aiReviewStandardDoc = require("../services/aiReviewStandardDoc");
const aiScoreAndReview = require("../services/aiScoreAndReview");
const { kindConfig } = require("../services/aiKinds");

// Which kind a route serves (ai-review.routes.js sets it): "design" for the
// original /api/ai-review/... paths, "execution" for /api/ai-review/execution/...
const kindOf = (req) => req.aiKind || "design";

// A version of the other kind is "not found" here, so one kind's page can
// never open or export the other's.
const findVersion = async (req) => {
  const standard = await aiReviewStandard.getStandard(req.params.id);
  return standard && (standard.kind || "design") === kindOf(req) ? standard : null;
};

// GET /api/ai-review/standard -- the active (newest) standard, or null if
// none has been generated yet, plus the background-generation status.
exports.getStandard = async (req, res) => {
  try {
    const standard = await aiReviewStandard.getLatestStandard(kindOf(req));
    return res.send({ standard, ...aiReviewStandard.getStatus(kindOf(req)) });
  } catch (err) {
    return res.status(500).send({ message: err.message || `查询 ${kindConfig(kindOf(req)).standardName}时发生错误。` });
  }
};

// GET /api/ai-review/standard/versions -- version history, newest first.
exports.listVersions = async (req, res) => {
  try {
    return res.send(await aiReviewStandard.listVersions(kindOf(req)));
  } catch (err) {
    return res.status(500).send({ message: err.message || "查询标准版本时发生错误。" });
  }
};

// GET /api/ai-review/standard/versions/:id
exports.getVersion = async (req, res) => {
  try {
    const standard = await findVersion(req);
    if (!standard) return res.status(404).send({ message: "标准版本不存在。" });
    return res.send(standard);
  } catch (err) {
    return res.status(500).send({ message: err.message || "查询标准版本时发生错误。" });
  }
};

// GET /api/ai-review/standard/versions/:id/export -- that version as a
// Word document (see services/aiReviewStandardDoc.js).
exports.exportVersion = async (req, res) => {
  try {
    const standard = await findVersion(req);
    if (!standard) return res.status(404).send({ message: "标准版本不存在。" });
    const buffer = await aiReviewStandardDoc.generateStandardDoc(standard);
    const fileName = encodeURIComponent(`${kindConfig(kindOf(req)).standardName.replace(/\s+/g, "")}_版本${standard.id}.docx`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="standard-${standard.id}.docx"; filename*=UTF-8''${fileName}`);
    return res.send(buffer);
  } catch (err) {
    return res.status(500).send({ message: err.message || "导出标准时发生错误。" });
  }
};

// POST /api/ai-review/standard/check { content, baseId } -- structural
// checks plus the AI's "out of the materials' basis" cautions for a pending
// human override, and a signature #saveRevision uses to accept these same
// cautions without re-running the check.
exports.checkRevision = async (req, res) => {
  try {
    return res.send(
      await aiReviewStandard.checkRevision({ content: req.body.content, baseId: req.body.baseId, kind: kindOf(req) })
    );
  } catch (err) {
    return res.status(err.status || 500).send({ message: err.message || "核查标准修订时发生错误。" });
  }
};

// POST /api/ai-review/standard/revisions { content, baseId, changeNote,
// cautions, signature } -- saves a human override as the new active version.
exports.saveRevision = async (req, res) => {
  try {
    const { content, baseId, changeNote, cautions, signature } = req.body;
    const standard = await aiReviewStandard.saveRevision({
      content,
      baseId,
      changeNote,
      cautions,
      signature,
      userId: req.userId,
      kind: kindOf(req),
    });
    return res.send(standard);
  } catch (err) {
    return res.status(err.status || 500).send({ message: err.message || "保存标准修订时发生错误。" });
  }
};

// POST /api/ai-review/standard/generate -- starts (or joins) a background
// generation. Each completed run inserts a new standard version rather than
// overwriting, see ai-review-standard.model.js.
exports.generateStandard = async (req, res) => {
  try {
    aiReviewStandard.startGeneration(req.userId, kindOf(req));
    return res.status(202).send(aiReviewStandard.getStatus(kindOf(req)));
  } catch (err) {
    return res.status(500).send({ message: err.message || `生成 ${kindConfig(kindOf(req)).standardName}时发生错误。` });
  }
};

// GET /api/ai-review/score-review -- every submitted plan with its current
// AI score and review and what its evaluation still needs, plus the
// current/last AI 打分加点评 batch status. Experts and admins (read-only
// for experts: running is admin only, see the routes).
exports.getScoreReview = async (req, res) => {
  try {
    const kind = kindOf(req);
    const standard = await aiReviewStandard.getLatestStandard(kind);
    const plans = await aiScoreAndReview.listPlans(standard, kind);
    return res.send({
      plans,
      job: aiScoreAndReview.getJobStatus(kind),
      standard: standard ? { id: standard.id, totalScore: standard.content.totalScore } : null,
    });
  } catch (err) {
    return res.status(500).send({ message: err.message || `查询 ${kindConfig(kindOf(req)).scoreReviewName}时发生错误。` });
  }
};

// POST /api/ai-review/score-review/run { planIds } -- starts the background
// batch over the plans the page shows; of those, only the ones whose
// evaluation still needs a score or review are processed (recomputed
// server-side).
exports.runScoreReview = async (req, res) => {
  try {
    const planIds = Array.isArray(req.body.planIds) ? req.body.planIds.map(Number).filter(Number.isInteger) : [];
    if (planIds.length === 0) return res.status(422).send({ message: "没有要处理的课程。" });
    const job = await aiScoreAndReview.startBatch({ kind: kindOf(req), userId: req.userId, planIds });
    return res.status(202).send(job);
  } catch (err) {
    return res.status(err.status || 500).send({ message: err.message || `启动 ${kindConfig(kindOf(req)).scoreReviewName}时发生错误。` });
  }
};
