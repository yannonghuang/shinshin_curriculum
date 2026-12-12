const { authJwt } = require("../middleware");
const plans = require("../controllers/plan.controller.js");

module.exports = function (app) {
  app.use(function (req, res, next) {
    res.header("Access-Control-Allow-Headers", "x-access-token, Origin, Content-Type, Accept");
    next();
  });

  // Only teachers author a new plan -- managers/experts manage existing
  // cases (suspend/delete/promote/review) but don't create their own.
  app.post("/api/plans", [authJwt.verifyToken, authJwt.isTeacher], plans.create);
  // attachUserIfPresent: stays publicly readable (the gallery browses this
  // unauthenticated), but resolves req.userId when a token is present so
  // ?mine=true can be scoped server-side to the actual caller (see findAll).
  app.get("/api/plans", [authJwt.attachUserIfPresent], plans.findAll);
  app.get("/api/plans/options", plans.getOptions);
  // 全部乡土课程's 语义搜索 -- before GET /api/plans/:id, which would
  // otherwise take "semantic-search" as an id.
  app.get("/api/plans/semantic-search", [authJwt.verifyToken, authJwt.isExpertOrAdmin], plans.semanticSearch);
  // 回收站 -- registered before GET /api/plans/:id for the same reason as
  // migrate-my-plans below. Owner or admin only (checked in the handlers).
  app.get("/api/plans/trash", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.findTrash);
  app.put("/api/plans/:id/restore", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.restore);
  app.delete("/api/plans/:id/permanent", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.purge);
  // attachUserIfPresent: stays reachable without login (submitted, non-
  // suspended plans are public), but resolves req.userId so findOne can let
  // the owner/admin through for a draft -- see findOne's visibility check.
  app.get("/api/plans/:id", [authJwt.attachUserIfPresent], plans.findOne);
  // Scoped to req.userId (the caller's own plans) -- teacher-only, same
  // gate as POST /api/plans, since "my plans" isn't a concept that applies
  // to an admin here. Backs the flashing 迁移 button in 我的乡土课程. Must be
  // registered before PUT /api/plans/:id below -- Express matches routes in
  // registration order, and :id would otherwise swallow this literal path
  // (treating "migrate-my-plans" as an id) first.
  app.put("/api/plans/migrate-my-plans", [authJwt.verifyToken, authJwt.isTeacher], plans.migrateMine);
  app.put("/api/plans/:id", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.update);
  app.delete(
    "/api/plans/:id/manual-migration",
    [authJwt.verifyToken, authJwt.isTeacherOrAdmin],
    plans.removeManualMigration
  );
  app.put("/api/plans/:id/suspend", [authJwt.verifyToken, authJwt.isAdmin], plans.suspend);
  app.put("/api/plans/:id/unsuspend", [authJwt.verifyToken, authJwt.isAdmin], plans.unsuspend);
  app.delete("/api/plans/:id", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.delete);

  // Online-fill -> .docx, rendered on the fly and streamed back (never
  // persisted) -- backs the 课程设计文件 panel's 下载/预览 commands.
  // attachUserIfPresent, like GET /api/plans/:id: viewing is open to the
  // owner/admin/expert or, for a public 优秀案例, anyone -- see
  // plan.controller.js#renderDoc's visibility check.
  app.get("/api/plans/:id/design-doc", [authJwt.attachUserIfPresent], plans.renderDoc);

  // Same on-the-fly, nothing-persisted shape as design-doc above, but for
  // one 课时's 实施记录 -- backs the 课程实施文件 panel's 下载/预览 commands.
  app.get("/api/plans/:id/lessons/:lessonIndex/execution-doc", [authJwt.attachUserIfPresent], plans.renderExecutionDoc);

  // Every 课时's 实施记录 in one .docx, same on-the-fly shape -- backs the 实施
  // header's 课程实施文件 panel's 下载/预览.
  app.get("/api/plans/:id/execution-doc", [authJwt.attachUserIfPresent], plans.renderAllExecutionDoc);

  // Upload counterparts of the two GET routes above (multipart "file") --
  // same path, POST instead of GET, same auth gate as PUT /api/plans/:id
  // (ownership enforced inside the handler, which forwards into #update).
  // Backs the 课程设计文件/课程实施文件 panels' own 上传 commands.
  app.post("/api/plans/:id/design-doc", [authJwt.verifyToken, authJwt.isTeacherOrAdmin], plans.uploadDesignDoc);
  app.post(
    "/api/plans/:id/lessons/:lessonIndex/execution-doc",
    [authJwt.verifyToken, authJwt.isTeacherOrAdmin],
    plans.uploadExecutionDoc
  );
};
