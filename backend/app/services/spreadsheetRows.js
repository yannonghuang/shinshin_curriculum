// First-sheet rows of an uploaded .xlsx/.csv as arrays of cell text, for the
// upload parsers that need a table and nothing else (课外读物推荐's book
// list, 学校管理's school import).
const ExcelJS = require("exceljs");

const cellText = (v) => {
  if (v == null) return "";
  if (v instanceof Date) return String(v.getFullYear());
  if (typeof v === "object") {
    if (v.richText) return v.richText.map((r) => r.text).join("");
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return String(v.result);
    return "";
  }
  // Large ISBNs come through as numbers -- never let them go exponential.
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v);
};

// Minimal RFC 4180 CSV (quoted fields, doubled quotes, CRLF).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function readRows(buffer, ext) {
  if (ext === "csv") {
    let text = buffer.toString("utf8");
    // Excel on Chinese Windows saves CSV as GBK; a UTF-8 decode of that is
    // full of U+FFFD.
    if ((text.match(/�/g) || []).length > 3) text = new TextDecoder("gbk").decode(buffer);
    return parseCsv(text.replace(/^﻿/, ""));
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows = [];
  sheet.eachRow({ includeEmpty: false }, (row) => rows.push((row.values || []).slice(1).map(cellText)));
  return rows;
}

module.exports = { cellText, parseCsv, readRows };
