const util = require("util");
const multer = require("multer");
const schools = require("../services/schools");

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const uploadSingle = util.promisify(multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES } }).single("file"));

const fail = (res, err, fallback) => {
  if (!err.status) console.error(fallback, err);
  return res.status(err.status || 500).send({ message: err.status ? err.message : fallback });
};

// GET /api/schools -- the whole directory, by code.
exports.list = async (req, res) => {
  try {
    return res.send(await schools.listSchools());
  } catch (err) {
    return fail(res, err, "加载学校列表时发生错误。");
  }
};

// POST /api/schools { code, name, address }
exports.create = async (req, res) => {
  try {
    const school = await schools.createSchool(req.body);
    return res.status(201).send(school);
  } catch (err) {
    return fail(res, err, "添加学校时发生错误。");
  }
};

// PUT /api/schools/:code { name, address }
exports.update = async (req, res) => {
  try {
    return res.send(await schools.updateSchool(req.params.code, req.body));
  } catch (err) {
    return fail(res, err, "修改学校时发生错误。");
  }
};

// DELETE /api/schools/:code
exports.delete = async (req, res) => {
  try {
    await schools.deleteSchool(req.params.code);
    return res.send({ message: "学校已删除。" });
  } catch (err) {
    return fail(res, err, "删除学校时发生错误。");
  }
};

// POST /api/schools/import (multipart: file, .xlsx/.csv)
exports.import = async (req, res) => {
  try {
    await uploadSingle(req, res);
    if (!req.file) return res.status(422).send({ message: "请上传学校文件。" });
    const fileName = Buffer.from(req.file.originalname, "latin1").toString("utf8");
    return res.send(await schools.importSchools(req.file.buffer, fileName));
  } catch (err) {
    if (err.code === "LIMIT_FILE_SIZE") return res.status(422).send({ message: "文件不能超过 5MB。" });
    return fail(res, err, "导入学校时发生错误。");
  }
};
