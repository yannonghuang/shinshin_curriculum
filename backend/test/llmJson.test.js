const test = require("node:test");
const assert = require("node:assert");
const { parseLlmJson } = require("../app/services/llmJson");

test("valid JSON unchanged", () => {
  assert.deepStrictEqual(parseLlmJson('{"a": [1, "x"], "b": {"c": null}}'), { a: [1, "x"], b: { c: null } });
});

test("code fence and stray prose stripped", () => {
  assert.deepStrictEqual(parseLlmJson('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepStrictEqual(parseLlmJson('好的，结果如下：{"a": 1} 以上。'), { a: 1 });
  assert.deepStrictEqual(parseLlmJson('["x", "y"]'), ["x", "y"]);
});

test("prod reply #121: verbatim ASCII quotes inside an array string", () => {
  const raw =
    '{"consistency": {"uncovered": ["能比较硗碛锅庄与其他地方锅庄的异同，并解释原因", "能判断不同传承方式的有效性（如"课堂教学vs社区传承""视频学习vs面对面学习"），并说明理由"], "orphans": [], "otherIssues": []}, "dimensions": [{"name": "选题", "score": 16}], "summary": "ok"}';
  const p = parseLlmJson(raw);
  assert.strictEqual(p.consistency.uncovered[1], '能判断不同传承方式的有效性（如"课堂教学vs社区传承""视频学习vs面对面学习"），并说明理由');
  assert.strictEqual(p.dimensions[0].score, 16);
  assert.strictEqual(p.summary, "ok");
});

test("inner quotes in object values, followed by text and by comma-text", () => {
  const p = parseLlmJson('{"rationale": "学生能说出"锅庄"的含义，并用"三步法",完成任务", "score": 3}');
  assert.strictEqual(p.rationale, '学生能说出"锅庄"的含义，并用"三步法",完成任务');
  assert.strictEqual(p.score, 3);
});

test("raw line breaks inside a string", () => {
  assert.deepStrictEqual(parseLlmJson('{"summary": "第一行\n第二行"}'), { summary: "第一行\n第二行" });
});

test("hopeless reply still throws the original error", () => {
  assert.throws(() => parseLlmJson("没有 JSON"), SyntaxError);
  assert.throws(() => parseLlmJson('{"a": [1, 2'), SyntaxError);
});
