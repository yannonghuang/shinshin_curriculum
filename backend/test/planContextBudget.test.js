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
