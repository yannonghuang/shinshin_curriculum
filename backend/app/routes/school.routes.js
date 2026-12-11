const { authJwt } = require("../middleware");
const controller = require("../controllers/school.controller.js");

module.exports = function (app) {
  app.use(function (req, res, next) {
    res.header("Access-Control-Allow-Headers", "x-access-token, Origin, Content-Type, Accept");
    next();
  });

  // Every school (code, name, address). Public: the sign-up page's school
  // picker needs it before anyone is logged in.
  app.get("/api/schools", controller.list);

  // Add one school (code, name, address). Super-admins only.
  app.post("/api/schools", [authJwt.verifyToken, authJwt.isSuper], controller.create);

  // Import schools from an uploaded .xlsx/.csv (学校编号/学校名称/地址
  // columns): new codes are added, existing ones updated. Super-admins only.
  app.post("/api/schools/import", [authJwt.verifyToken, authJwt.isSuper], controller.import);
};
