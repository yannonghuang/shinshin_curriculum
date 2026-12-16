const test = require("node:test");
const assert = require("node:assert");
const { planDates, resolveEndDate, keepEndDate } = require("../app/services/planDates");

test("planDates: fixed start, default end and the one-month window", () => {
  assert.deepStrictEqual(planDates(2026, "春季"), { startDate: "2026-03-01", defaultEndDate: "2026-07-01", minEndDate: "2026-07-01", maxEndDate: "2026-08-01" });
  assert.deepStrictEqual(planDates("2026", "秋季"), { startDate: "2026-09-01", defaultEndDate: "2027-01-01", minEndDate: "2027-01-01", maxEndDate: "2027-02-01" });
  assert.strictEqual(planDates(2026, null), null);
});

test("resolveEndDate: blank or default -> null, in range kept, else an error", () => {
  assert.deepStrictEqual(resolveEndDate("", 2026, "春季"), { value: null });
  assert.deepStrictEqual(resolveEndDate("2026-07-01", 2026, "春季"), { value: null });
  assert.deepStrictEqual(resolveEndDate("2026-07-15", 2026, "春季"), { value: "2026-07-15" });
  assert.deepStrictEqual(resolveEndDate("2026-08-01", 2026, "春季"), { value: "2026-08-01" });
  assert.deepStrictEqual(resolveEndDate("2027-01-20", 2026, "秋季"), { value: "2027-01-20" });
  assert.ok(resolveEndDate("2026-08-02", 2026, "春季").error);
  assert.ok(resolveEndDate("2026-06-30", 2026, "春季").error); // earlier than the default
  assert.ok(resolveEndDate("2026-12-20", 2026, "秋季").error);
  assert.ok(resolveEndDate("2026-02-30", 2026, "春季").error);
  assert.ok(resolveEndDate("2026-07-15", 2026, null).error);
});

test("keepEndDate: a stored date that no longer fits falls back to the default", () => {
  assert.strictEqual(keepEndDate("2026-07-15", 2026, "春季"), "2026-07-15");
  assert.strictEqual(keepEndDate("2026-07-15", 2026, "秋季"), null);
  assert.strictEqual(keepEndDate(null, 2026, "秋季"), null);
});
