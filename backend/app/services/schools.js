// The school directory (schools table: code, name, address): the label every
// screen shows for a school, plus 学校管理 (admins and super-admins): adding,
// editing and importing schools; deleting one is super-only.
const db = require("../models");
const { readRows } = require("./spreadsheetRows");

const MAX_IMPORT_ROWS = 5000;
const MAX_FIELD_LENGTH = 255;

// Schools are shown by address everywhere (it is the school's registered
// name plus its location, so same-named schools can be told apart). A
// school without an address falls back to its name.
const schoolLabel = (school) => (school ? school.address || school.name || "" : "");

const userError = (message, status = 422) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const listSchools = () =>
  db.school.findAll({ attributes: ["code", "name", "address"], order: [["code", "ASC"]] });

// "123" -> 123; anything that isn't a positive whole number -> null.
const parseCode = (raw) => {
  const text = String(raw == null ? "" : raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const code = Number(text);
  return code > 0 && code <= 2147483647 ? code : null;
};

// Returns an error message for the fields, or null when they are fine.
// Code and address are required; the name is optional.
const validateFields = ({ code, name, address }) => {
  if (code === null) return "学校编号须为正整数。";
  if (!address) return "请填写学校名称。";
  if ((name && name.length > MAX_FIELD_LENGTH) || address.length > MAX_FIELD_LENGTH) return `学校名称和欣欣学校名称不能超过 ${MAX_FIELD_LENGTH} 个字。`;
  return null;
};

// A blank name is stored as NULL.
const cleanFields = (body) => ({
  code: parseCode(body.code),
  name: String(body.name == null ? "" : body.name).trim() || null,
  address: String(body.address == null ? "" : body.address).trim(),
});

async function createSchool(body) {
  const fields = cleanFields(body || {});
  const error = validateFields(fields);
  if (error) throw userError(error);
  if (await db.school.findByPk(fields.code)) throw userError(`学校编号 ${fields.code} 已存在。`, 409);
  return db.school.create(fields);
}

// Edits a school's name and address; the code is its identity (teachers
// reference it) and can't be changed.
async function updateSchool(code, body) {
  const school = await db.school.findByPk(parseCode(code) || 0);
  if (!school) throw userError("学校不存在。", 404);
  const fields = cleanFields({ ...(body || {}), code: school.code });
  const error = validateFields(fields);
  if (error) throw userError(error);
  return school.update({ name: fields.name, address: fields.address });
}

// Deletes a school that no account belongs to -- users.school_code is a
// foreign key, so a school with teachers has to have them moved first.
async function deleteSchool(code) {
  const school = await db.school.findByPk(parseCode(code) || 0);
  if (!school) throw userError("学校不存在。", 404);
  const users = await db.user.count({ where: { schoolCode: school.code } });
  if (users > 0) throw userError(`该学校下还有 ${users} 个账号，请先为这些账号更换学校后再删除。`, 409);
  await school.destroy();
}

// The UI calls the address field 学校名称 and the name field 欣欣学校名称.
// Accepts those headers plus the export's own (学校编号/欣欣学校名称/地址,
// see schools_export_basic.csv). The 欣欣学校名称 column is optional.
const COLUMN_PATTERNS = {
  code: /^(学校编号|编号|学校代码|代码|code)$/i,
  name: /^(欣欣学校名称|name)$/i,
  address: /^(学校名称|地址|学校地址|address)$/i,
};

// The first of the top rows that names the code and address columns.
function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i += 1) {
    const cells = rows[i].map((c) => String(c || "").trim());
    const columns = {};
    for (const [key, pattern] of Object.entries(COLUMN_PATTERNS)) {
      const index = cells.findIndex((c) => pattern.test(c));
      if (index >= 0) columns[key] = index;
    }
    if (columns.code !== undefined && columns.address !== undefined) return { headerIndex: i, columns };
  }
  return null;
}

// Imports schools from an uploaded .xlsx/.csv. A code already in the
// directory gets the file's address, and its name too when the file gives
// one (a blank or missing name keeps the current name); a new code is added. Rows with a bad code or a missing
// address, and repeats of a code earlier in
// the file, are skipped and reported by spreadsheet row number. All or
// nothing: one transaction.
async function importSchools(buffer, fileName) {
  const ext = String(fileName || "").split(".").pop().toLowerCase();
  if (!["xlsx", "csv"].includes(ext)) throw userError("请上传 .xlsx 或 .csv 文件。");
  let rows;
  try {
    rows = await readRows(buffer, ext);
  } catch (e) {
    throw userError("无法读取文件，请确认是有效的 Excel (.xlsx) 或 CSV 文件。");
  }
  const header = findHeader(rows);
  if (!header) throw userError("未找到表头：需要「学校编号」和「学校名称」（或「地址」）两列（「欣欣学校名称」列可选）。");
  const { headerIndex, columns } = header;

  const skipped = [];
  const seen = new Set();
  const valid = [];
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    const rowNumber = i + 1;
    const raw = {
      code: row[columns.code],
      name: columns.name === undefined ? "" : row[columns.name],
      address: row[columns.address],
    };
    if (Object.values(raw).every((v) => !String(v == null ? "" : v).trim())) continue;
    const fields = cleanFields(raw);
    const error = validateFields(fields);
    if (error) {
      skipped.push({ row: rowNumber, code: String(raw.code == null ? "" : raw.code).trim(), reason: error });
      continue;
    }
    if (seen.has(fields.code)) {
      skipped.push({ row: rowNumber, code: String(fields.code), reason: "学校编号在文件中重复，已跳过。" });
      continue;
    }
    seen.add(fields.code);
    valid.push(fields);
  }
  if (valid.length + skipped.length > MAX_IMPORT_ROWS) throw userError(`一次最多导入 ${MAX_IMPORT_ROWS} 所学校。`);

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  await db.sequelize.transaction(async (transaction) => {
    const existing = new Map(
      (await db.school.findAll({ where: { code: [...seen] }, transaction })).map((s) => [s.code, s])
    );
    for (const fields of valid) {
      const current = existing.get(fields.code);
      if (!current) {
        await db.school.create(fields, { transaction });
        created += 1;
        continue;
      }
      const name = fields.name || current.name;
      if (current.name !== name || current.address !== fields.address) {
        await current.update({ name, address: fields.address }, { transaction });
        updated += 1;
      } else {
        unchanged += 1;
      }
    }
  });
  return { created, updated, unchanged, skipped };
}

module.exports = { schoolLabel, listSchools, createSchool, updateSchool, deleteSchool, importSchools, findHeader, parseCode };
