const test = require("node:test");
const assert = require("node:assert");
const E = require("../app/services/executionEvidence");
const { itemsOf, levelFor, buildSystemPrompt } = require("../app/services/aiPlanEvaluation");

const levels = (w) => [
  { label: "优秀", range: `${Math.round(w * 0.85)}-${w}` },
  { label: "待改进", range: `0-${Math.round(w * 0.85) - 1}` },
];
const std = {
  dimensions: [
    {
      name: "一、有温度",
      weight: 10,
      criteria: ["1.1 情感安全与表达（5分）：评价要点：…；示范：…；证据来源：课堂描述", "1.2 自我觉察（5分）：评价要点：…"],
      levels: levels(10),
    },
    {
      name: "二、有深度",
      weight: 23,
      criteria: [
        "2.1 驱动问题的真实性与开放性（6分）：评价要点：…",
        "2.2 持续探究的完整性与深度（9分）：示范：链条完整、持续≥4课时、有迭代调整记录；合格：链条基本完整、持续3课时左右；萌芽：…",
        "2.4 反思与修订的发生（8分）：评价要点：…",
      ],
      levels: levels(23),
    },
    { name: "三、有广度", weight: 7, criteria: ["3.3 学习空间的拓展（7分）：评价要点：…"], levels: levels(7) },
  ],
};

test("kinds come from item names, thresholds from the item text", () => {
  assert.deepStrictEqual(E.standardItems(std, itemsOf).map((i) => `${i.code}:${i.kind}`), ["1.1:recurring", "1.2:recurring", "2.1:once", "2.2:chain", "2.4:recurring", "3.3:places"]);
  assert.deepStrictEqual(E.chainThresholds(std.dimensions[1].criteria[1]), { hi: 4, lo: 3 });
  assert.deepStrictEqual(E.chainThresholds("示范：链条完整"), { hi: 10, lo: 8 });
  assert.strictEqual(E.standardItems({ dimensions: [{ name: "x", weight: 5, criteria: ["切口小"], levels: [] }] }, itemsOf), null);
});

test("a quote must come from the lesson's own text", () => {
  const sec = "学生分组走访村里的老人记录口述历史并整理成访谈稿".replace(/[^\p{L}\p{N}]/gu, "");
  assert.ok(E.quoteFound(sec, "学生分组走访村里的老人，记录口述历史"));
  assert.ok(!E.quoteFound(sec, "学生在课堂上积极发言并完成了海报"));
  assert.ok(!E.quoteFound(sec, "老人"));
});

test("judge: recurring by share, places without a cliff, growth needs both halves", () => {
  const ctx = { lessonCount: 4, covered: 4, chain: { hi: 4, lo: 3 }, iteration: false };
  const ev = (lessons, level = "specific", extra = {}) => lessons.map((lesson) => ({ lesson, level, ...extra }));
  assert.strictEqual(E.judge("recurring", ev([1, 2, 3]), ctx).band, "示范");
  assert.strictEqual(E.judge("recurring", ev([1]), ctx).band, "萌芽");
  assert.strictEqual(E.judge("recurring", [], ctx).pct, 0);
  assert.strictEqual(E.judge("places", ev([2], "specific", { place: "community" }), ctx).band, "合格");
  assert.strictEqual(E.judge("places", ev([1, 3], "specific", { place: "field" }), ctx).band, "示范");
  const none = E.judge("places", [], ctx);
  assert.strictEqual(none.band, "萌芽");
  assert.ok(none.pct > 0);
  assert.strictEqual(E.judge("growth", ev([1, 2, 3]), ctx).band, "示范");
  assert.strictEqual(E.judge("growth", ev([1, 2]), ctx).band, "合格");
  assert.strictEqual(E.judge("chain", [], { ...ctx, iteration: true }).band, "示范");
  assert.strictEqual(E.judge("chain", [], ctx).band, "合格");
});

test("scoreByEvidence: one call per lesson with content, unverified quotes dropped, reasons name lessons", async () => {
  const lessons = [
    { index: 1, hasContent: true, text: "第一课时：学生围绕“村里的老手艺为什么没人学了”提出问题，小组讨论后分享。" },
    { index: 2, hasContent: true, text: "第二课时：学生走访村里的竹编老人，记录访谈并修改了调查方案。" },
    { index: 3, hasContent: false, text: "该课时暂无实施记录或已上传的支撑材料文件。" },
  ];
  const calls = [];
  const chat = async ({ messages, thinking, temperature }) => {
    calls.push({ thinking, temperature });
    const lesson = messages[0].content.includes("第一课时") ? 1 : 2;
    const items =
      lesson === 1
        ? [
            { item: "1.1", level: "specific", quote: "小组讨论后分享" },
            { item: "2.1", level: "specific", quote: "村里的老手艺为什么没人学了" },
            { item: "1.2", level: "specific", quote: "这句话不在材料里出现过的一句" },
          ]
        : [
            { item: "1.1", level: "general", quote: "学生走访村里的竹编老人" },
            { item: "2.4", level: "specific", quote: "修改了调查方案", iteration: true },
            { item: "3.3", level: "specific", quote: "学生走访村里的竹编老人", place: "field" },
          ];
    return { text: JSON.stringify({ items }), model: "test-model" };
  };
  const r = await E.scoreByEvidence({ standardContent: std, parts: { head: "课程标题：x", lessons }, itemsOf, levelFor, chat });
  assert.strictEqual(calls.length, 2);
  assert.ok(calls.every((c) => c.thinking === false && c.temperature === 0));
  assert.strictEqual(r.claimed, 6);
  assert.strictEqual(r.verified, 5);
  const item = (code) => r.dimensionScores.flatMap((d) => d.items).find((i) => i.name.startsWith(code));
  assert.strictEqual(item("1.2").score, 0);
  assert.match(item("1.2").rationale, /各课时均未见相关实施证据/);
  assert.match(item("2.1").rationale, /第 1 课时有具体证据（如第 1 课时：「村里的老手艺为什么没人学了」）/);
  assert.match(item("3.3").rationale, /第 2 课时有真实场域学习/);
  assert.match(item("1.1").rationale, /不足：第 3 课时未记录/);
  const total = r.dimensionScores.reduce((a, d) => a + d.score, 0);
  assert.strictEqual(r.totalScore, Math.round(total * 10) / 10);
  r.dimensionScores.forEach((d) => assert.strictEqual(d.score, d.items.reduce((a, i) => a + i.score, 0)));
});

test("the 总评 turn after an evidence score asks for summary + bonus only", () => {
  const p = buildSystemPrompt({ kind: "execution", score: true, review: true, std: { content: std }, evidenceScored: true, givenScore: { totalScore: 1 } });
  assert.match(p, /总评与附加维度评定/);
  assert.doesNotMatch(p, /逐维度打分/);
  assert.match(p, /"summary": "\.\.\.", "bonus"/);
  assert.doesNotMatch(p, /"dimensions"/);
});

test("evidence from a picture reading names the picture in the item reason", () => {
  const { transcriptLines } = require("../app/services/planContext");
  const arts = [
    { id: 1, attachmentName: "学习单1.jpg", category: "图片" },
    { id: 2, attachmentName: "课堂.jpg", category: "图片" },
  ];
  const tr = [
    { artifactId: 1, contentHash: "a", kind: "worksheet", description: "学生填写的学习单", handwritten: "我发现奶奶编的竹篮要用三种竹子" },
    { artifactId: 2, contentHash: "b", kind: "class_photo", description: "学生在村口围着竹编老人观看编织" },
  ];
  const text = ["第一课时：学生分组观察竹编。", ...transcriptLines(arts, tr)].join("\n");
  assert.deepStrictEqual(E.pictureOf(text, "奶奶编的竹篮要用三种竹子"), { name: "学习单1.jpg", kind: "学习单" });
  assert.deepStrictEqual(E.pictureOf(text, "学生在村口围着竹编老人观看编织"), { name: "课堂.jpg", kind: "课堂照片" });
  assert.strictEqual(E.pictureOf(text, "学生分组观察竹编"), null);

  const lessons = [{ index: 1, hasContent: true, text }];
  const items = E.standardItems(std, itemsOf);
  const r = E.scoreEvidence({
    standardContent: std,
    items,
    lessons,
    levelFor,
    evidence: [
      { item: "1.1", lesson: 1, level: "specific", quote: "我发现奶奶编的竹篮要用三种竹子" },
      { item: "1.2", lesson: 1, level: "specific", quote: "学生分组观察竹编" },
      { item: "1.2", lesson: 1, level: "specific", quote: "学生在村口围着竹编老人观看编织" },
    ],
  });
  const item = (code) => r.dimensionScores.flatMap((d) => d.items).find((i) => i.name.startsWith(code));
  assert.match(item("1.1").rationale, /如第 1 课时图片【学习单1\.jpg】（学习单）：「我发现奶奶编的竹篮要用三种竹子」/);
  assert.match(item("1.1").rationale, /其中第 1 课时的证据来自上传的图片（【学习单1\.jpg】）/);
  assert.match(item("1.2").rationale, /如第 1 课时：「学生分组观察竹编」/);
  assert.match(item("1.2").rationale, /来自上传的图片（【课堂\.jpg】），如第 1 课时图片【课堂\.jpg】（课堂照片）/);
});

test("the 实施 prompts ask the AI to name pictures it cites", () => {
  const p = buildSystemPrompt({ kind: "execution", score: true, review: true, std: "标准", consistency: null });
  assert.match(p, /写明课时与图片名称及类别/);
});
