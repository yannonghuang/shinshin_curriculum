const { authJwt } = require("../middleware");
const aiReview = require("../controllers/ai-review.controller.js");

module.exports = function (app) {
  app.use(function (req, res, next) {
    res.header("Access-Control-Allow-Headers", "x-access-token, Origin, Content-Type, Accept");
    next();
  });

  // AI 点评 is reserved to experts and admins (super included, see
  // authJwt.isExpertOrAdmin). Two kinds (services/aiKinds.js), same routes:
  // /api/ai-review/...           -- AI 设计点评标准 / AI 设计打分加点评
  // /api/ai-review/execution/... -- AI 实施点评标准 / AI 实施打分加点评
  const guard = [authJwt.verifyToken, authJwt.isExpertOrAdmin];
  // AI 打分加点评: experts read it, admins (super included, see
  // authJwt.isAdmin) can also run the batch.
  const adminGuard = [authJwt.verifyToken, authJwt.isAdmin];
  [
    ["/api/ai-review", "design"],
    ["/api/ai-review/execution", "execution"],
  ].forEach(([base, kind]) => {
    const setKind = (req, res, next) => {
      req.aiKind = kind;
      next();
    };
    app.get(`${base}/standard`, guard, setKind, aiReview.getStandard);
    app.get(`${base}/standard/versions`, guard, setKind, aiReview.listVersions);
    app.get(`${base}/standard/versions/:id`, guard, setKind, aiReview.getVersion);
    app.get(`${base}/standard/versions/:id/export`, guard, setKind, aiReview.exportVersion);
    app.post(`${base}/standard/check`, guard, setKind, aiReview.checkRevision);
    app.post(`${base}/standard/revisions`, guard, setKind, aiReview.saveRevision);
    app.post(`${base}/standard/generate`, guard, setKind, aiReview.generateStandard);
    app.get(`${base}/score-review`, guard, setKind, aiReview.getScoreReview);
    app.post(`${base}/score-review/run`, adminGuard, setKind, aiReview.runScoreReview);
  });
};
