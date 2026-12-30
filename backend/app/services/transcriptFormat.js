// How picture readings (artifact_transcripts) are written into a 课时's
// scoring text, and how that text is read back to tell which picture a
// quote came from. planContext writes it; executionEvidence reads it -- both
// use this module so the two can't drift.
const TRANSCRIPT_KINDS = { worksheet: "学习单", student_work: "学生作品", chat_screenshot: "聊天截图", class_photo: "课堂照片" };
const TRANSCRIPT_HEADING = "以下是已上传图片的内容识读（AI 读图所得；手写内容为学生或师生本人所写，照片描述为画面所见）：";

const pictureLabel = (name, kind) => `【${name}】（${TRANSCRIPT_KINDS[kind]}）`;

const LABEL_RE = new RegExp(`【([^】\\n]+)】（(${Object.values(TRANSCRIPT_KINDS).join("|")})）`, "g");

// A 课时's text -> { before: the text ahead of the readings, pictures:
// [{ name, kind (学习单 etc.), text }] }, one per picture reading.
function splitPictures(text) {
  const s = String(text || "");
  const at = s.indexOf(TRANSCRIPT_HEADING);
  if (at < 0) return { before: s, pictures: [] };
  const rest = s.slice(at + TRANSCRIPT_HEADING.length);
  const marks = [...rest.matchAll(LABEL_RE)];
  const pictures = marks.map((m, i) => ({
    name: m[1],
    kind: m[2],
    text: rest.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : rest.length),
  }));
  return { before: s.slice(0, at), pictures };
}

module.exports = { TRANSCRIPT_KINDS, TRANSCRIPT_HEADING, pictureLabel, splitPictures };
