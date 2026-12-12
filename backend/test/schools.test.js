const test = require("node:test");
const assert = require("node:assert");
const ExcelJS = require("exceljs");
const { findHeader, parseCode, schoolLabel } = require("../app/services/schools");
const { readRows } = require("../app/services/spreadsheetRows");

test("schoolLabel: address, falling back to name", () => {
  assert.strictEqual(schoolLabel({ name: "欣欣小学", address: "吉林省通化市通化县快大茂镇中心小学" }), "吉林省通化市通化县快大茂镇中心小学");
  assert.strictEqual(schoolLabel({ name: "欣欣小学", address: null }), "欣欣小学");
  assert.strictEqual(schoolLabel(null), "");
});

test("parseCode: positive whole numbers only", () => {
  assert.strictEqual(parseCode("12"), 12);
  assert.strictEqual(parseCode(" 20533 "), 20533);
  for (const bad of ["", "0", "-3", "1.5", "abc", null, undefined, "99999999999"]) assert.strictEqual(parseCode(bad), null, String(bad));
});

test("findHeader: the export's own headers, below a title row", () => {
  const rows = [
    ["学校名单"],
    ["学校编号", "欣欣学校名称", "教育局注册校名", "地址"],
    ["1", "A小学", "", "某省某县"],
  ];
  assert.deepStrictEqual(findHeader(rows), { headerIndex: 1, columns: { code: 0, name: 1, address: 3 } });
  // The name column is optional; code and address are not.
  assert.deepStrictEqual(findHeader([["编号", "地址"]]), { headerIndex: 0, columns: { code: 0, address: 1 } });
  assert.strictEqual(findHeader([["编号", "名称"]]), null);
  // The UI's own labels: 学校名称 is the address, 欣欣学校名称 the name.
  assert.deepStrictEqual(findHeader([["学校编号", "学校名称", "欣欣学校名称"]]), { headerIndex: 0, columns: { code: 0, address: 1, name: 2 } });
  assert.deepStrictEqual(findHeader([["学校编号", "学校名称"]]), { headerIndex: 0, columns: { code: 0, address: 1 } });
});

test("readRows: an .xlsx's first sheet as cell text", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("学校");
  ws.addRow(["学校编号", "学校名称", "地址"]);
  ws.addRow([20534, "新学校", "河北省邯郸市魏县新学校"]);
  const rows = await readRows(Buffer.from(await wb.xlsx.writeBuffer()), "xlsx");
  assert.deepStrictEqual(rows, [
    ["学校编号", "学校名称", "地址"],
    ["20534", "新学校", "河北省邯郸市魏县新学校"],
  ]);
});
