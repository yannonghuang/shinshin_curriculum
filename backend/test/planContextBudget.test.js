const test = require("node:test");
const assert = require("node:assert");
const { fairShare } = require("../app/services/planContext");

test("fairShare keeps short texts whole and splits the rest fairly", () => {
  const out = fairShare(["a".repeat(100), "b".repeat(5000), "c".repeat(5000)], 3000);
  assert.strictEqual(out[0], "a".repeat(100));
  assert.ok(out[1].startsWith("b".repeat(1450)) && out[1].includes("已截断"));
  assert.ok(out[2].startsWith("c".repeat(1450)) && out[2].includes("已截断"));
});

test("fairShare leaves everything intact when it fits", () => {
  const texts = ["x".repeat(800), "y".repeat(900)];
  assert.deepStrictEqual(fairShare(texts, 5000), texts);
});

test("transcriptLines orders student work first, skips slides and duplicates, and caps", () => {
  const { transcriptLines } = require("../app/services/planContext");
  const arts = [1, 2, 3, 4, 5].map((id) => ({ id, attachmentName: `p${id}.jpg`, category: "图片" }));
  const tr = [
    { artifactId: 1, contentHash: "a", kind: "class_photo", description: "学生分组涂色" },
    { artifactId: 2, contentHash: "b", kind: "slide", description: "课件页" },
    { artifactId: 3, contentHash: "c", kind: "worksheet", description: "学习单", handwritten: "猜想 → 八道工序" },
    { artifactId: 4, contentHash: "c", kind: "worksheet", description: "学习单", handwritten: "猜想 → 八道工序" },
  ];
  const out = transcriptLines(arts, tr);
  assert.ok(out[0].includes("内容识读"));
  const body = out[1];
  assert.ok(body.indexOf("p3.jpg") < body.indexOf("p1.jpg"));
  assert.ok(!body.includes("p2.jpg") && !body.includes("p4.jpg"));
  assert.ok(body.includes("手写内容：\n猜想 → 八道工序") && body.includes("画面：学生分组涂色"));
  assert.deepStrictEqual(transcriptLines(arts, []), []);
  const capped = transcriptLines(arts, tr, 20)[1];
  assert.ok(capped.includes("已截断") && capped.includes("另有 1 张"));
});
