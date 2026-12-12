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

  // Add one school (code and address required, name optional). Admins and
  // super-admins.
  app.post("/api/schools", [authJwt.verifyToken, authJwt.isAdmin], controller.create);

  // Import schools from an uploaded .xlsx/.csv (学校编号/学校名称 columns,
  // 欣欣学校名称 optional): new codes are added, existing ones updated. Admins
  // and super-admins.
  app.post("/api/schools/import", [authJwt.verifyToken, authJwt.isAdmin], controller.import);

  // Edit a school's name and address (the code can't change). Admins and
  // super-admins.
  app.put("/api/schools/:code", [authJwt.verifyToken, authJwt.isAdmin], controller.update);

  // Delete a school that no account belongs to. Super-admins only.
  app.delete("/api/schools/:code", [authJwt.verifyToken, authJwt.isSuper], controller.delete);
};
