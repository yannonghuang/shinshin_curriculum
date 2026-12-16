// 开始日期 / 结束日期 of a plan, derived from its 年份 + 学季:
//   春季 Y: starts Y-03-01 (fixed); ends Y-07-01 by default
//   秋季 Y: starts Y-09-01 (fixed); ends (Y+1)-01-01 by default
// The owning teacher may move the end date later, by up to one month (never
// earlier than its default). plans.end_date stores only such an adjustment -- NULL means
// the default, so a plan follows its 年份/学季 until the teacher changes it.
// Mirrored by react-app/src/constants/plan-options.js#planDates; keep the two
// in step.

const iso = (y, m) => `${y}-${String(m).padStart(2, "0")}-01`;

function planDates(year, season) {
  const y = Number(year);
  if (!Number.isInteger(y)) return null;
  if (season === "春季") return { startDate: iso(y, 3), defaultEndDate: iso(y, 7), minEndDate: iso(y, 7), maxEndDate: iso(y, 8) };
  if (season === "秋季") return { startDate: iso(y, 9), defaultEndDate: iso(y + 1, 1), minEndDate: iso(y + 1, 1), maxEndDate: iso(y + 1, 2) };
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (s) => {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// The value to store for a requested end date: null for blank or the
// default, the date itself when within range. { error } otherwise.
function resolveEndDate(endDate, year, season) {
  if (endDate === null || endDate === undefined || endDate === "") return { value: null };
  const s = String(endDate).slice(0, 10);
  const dates = planDates(year, season);
  if (!dates) return { error: "请先选择年份和学季，再设置结束日期。" };
  if (!isRealDate(s)) return { error: "结束日期无效。" };
  if (s < dates.minEndDate || s > dates.maxEndDate) {
    return { error: `结束日期须在 ${dates.minEndDate} 至 ${dates.maxEndDate} 之间。` };
  }
  return { value: s === dates.defaultEndDate ? null : s };
}

// A stored end date that still fits the (possibly changed) 年份/学季, else
// null (back to the default).
function keepEndDate(stored, year, season) {
  if (!stored) return null;
  const r = resolveEndDate(stored, year, season);
  return r.error ? null : r.value;
}

module.exports = { planDates, resolveEndDate, keepEndDate };
