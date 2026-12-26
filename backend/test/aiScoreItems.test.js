const test = require("node:test");
const assert = require("node:assert");
const { reconcileScore, itemsOf } = require("../app/services/aiPlanEvaluation");

const dim = {
  name: "一、有温度（SEL渗透）",
  weight: 15,
  criteria: ["1.1 情感安全与表达（8分）：评价要点：…", "1.2 自我觉察（7分）：评价要点：…"],
  levels: [
    { label: "优秀", range: "13-15" },
    { label: "良好", range: "10-12" },
    { label: "合格", range: "8-9" },
    { label: "待改进", range: "0-7" },
  ],
};
const plain = { name: "选题", weight: 20, criteria: ["切口小而具体", "驱动问题明确"], levels: [{ label: "优秀", range: "18-20" }, { label: "良好", range: "15-17" }] };

test("itemsOf reads per-item points only when they add up to the weight", () => {
  assert.deepStrictEqual(itemsOf(dim), [{ name: "1.1 情感安全与表达", max: 8 }, { name: "1.2 自我觉察", max: 7 }]);
  assert.strictEqual(itemsOf(plain), null);
  assert.strictEqual(itemsOf({ ...dim, weight: 30 }), null);
});

test("reconcileScore sums clamped items and reads the level off the bands", () => {
  const out = reconcileScore(
    { dimensions: [dim, plain] },
    {
      dimensions: [
        { name: dim.name, level: "优秀", score: 15, items: [{ name: "1.1 情感", score: 6.5, rationale: "a" }, { name: "1.2", score: 9, rationale: "b" }] },
        { name: "选题", level: "优秀", score: 16.5, rationale: "c" },
      ],
      summary: "s",
    }
  );
  const [a, b] = out.dimensionScores;
  assert.deepStrictEqual(a.items.map((it) => it.score), [6.5, 7]);
  assert.strictEqual(a.score, 13.5);
  assert.strictEqual(a.level, "优秀");
  assert.strictEqual(b.score, 16.5);
  assert.strictEqual(b.level, "良好");
  assert.strictEqual(b.items, undefined);
  assert.strictEqual(out.totalScore, 30);
});

test("a score between integer bands falls in the lower band", () => {
  const out = reconcileScore({ dimensions: [dim] }, { dimensions: [{ name: dim.name, items: [{ score: 6 }, { score: 6.5 }] }] });
  assert.strictEqual(out.dimensionScores[0].score, 12.5);
  assert.strictEqual(out.dimensionScores[0].level, "良好");
});

test("a stated shortfall is shown after the rationale and rules out full marks", () => {
  const out = reconcileScore(
    { dimensions: [dim] },
    {
      dimensions: [
        {
          name: dim.name,
          items: [
            { name: "1.1", rationale: "有契约", shortfall: "不足：缺少学生原话", score: 8 },
            { name: "1.2", rationale: "证据充分。", shortfall: "无", score: 7 },
          ],
        },
      ],
    }
  );
  const [a, b] = out.dimensionScores[0].items;
  assert.strictEqual(a.score, 7.5);
  assert.strictEqual(a.rationale, "有契约。不足：缺少学生原话");
  assert.strictEqual(b.score, 7);
  assert.strictEqual(b.rationale, "证据充分。");
});

test("points lost without a stated shortfall are marked as unexplained", () => {
  const out = reconcileScore(
    { dimensions: [dim] },
    { dimensions: [{ name: dim.name, items: [{ name: "1.1", rationale: "氛围包容", shortfall: "无", score: 7 }, { name: "1.2", rationale: "充分", score: 7 }] }] }
  );
  const [a, b] = out.dimensionScores[0].items;
  assert.strictEqual(a.rationale, "氛围包容。不足：AI 未说明具体扣分原因。");
  assert.strictEqual(b.rationale, "充分");
});

test("the 教师反思质量 bonus stays in its level's band and explains deductions", () => {
  const { reconcileBonus } = require("../app/services/aiPlanEvaluation");
  assert.deepStrictEqual(reconcileBonus(null), { bonusScore: null, bonus: null });
  const a = reconcileBonus({ level: "示范", rationale: "对照SEL反思", shortfall: "无", score: 5 });
  assert.strictEqual(a.bonusScore, 5);
  assert.strictEqual(a.bonus.rationale, "对照SEL反思");
  assert.strictEqual(reconcileBonus({ level: "示范", score: 2 }).bonusScore, 3);
  assert.strictEqual(reconcileBonus({ level: "合格", score: 4 }).bonusScore, 2.5);
  assert.strictEqual(reconcileBonus({ level: "萌芽（未见教师反思）", score: 1 }).bonusScore, 0);
  const b = reconcileBonus({ level: "示范", rationale: "有深度", shortfall: "缺少学生表现", score: 5 });
  assert.strictEqual(b.bonusScore, 4.5);
  assert.strictEqual(b.bonus.rationale, "有深度。不足：缺少学生表现");
  assert.strictEqual(reconcileBonus({ level: "合格", rationale: "一般", score: 2 }).bonus.rationale, "一般。不足：AI 未说明具体扣分原因。");
});
