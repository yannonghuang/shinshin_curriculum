const fs = require("fs");
const JSZip = require("jszip");
const dynamicDocGenerator = require("./dynamicDocGenerator");
const textExtract = require("./textExtract");
const designOverlap = require("./designOverlap");
const db = require("../models");

// Builds the same "what does this plan/lesson actually contain" text used
// both by review.controller.js's AI-review prompt and by the co-pilot's
// pageContext awareness (chat.controller.js) -- lifted out of
// review.controller.js so both consumers see identical content, not two
// slowly-diverging copies.

const findExecutionRecord = (plan, lessonIndex) => {
  const records = Array.isArray(plan.executionFormData) ? plan.executionFormData : [];
  return records.find((r) => Number(r.index) === Number(lessonIndex)) || {};
};

// Schema-agnostic (field keys come from whichever template_versions row is
// active, not a fixed list) -- any non-empty answer, ignoring the sparse
// array's own `index` bookkeeping key, counts as "has content".
const hasAnswerContent = (record) =>
  Object.entries(record || {}).some(([key, value]) => key !== "index" && value != null && String(value).trim() !== "");

// Which uploaded artifact's actual *content* (not just its filename) gets
// read in: documents first -- .docx, .pptx and .pdf (text layer), read
// together, Word first -- else photos/videos, which add no text (no image
// reading). Legacy .doc/.ppt aren't extractable.
const WORD_EXTS = ["docx"];
const PPT_EXTS = ["pptx"];
const PDF_EXTS = ["pdf"];
const DOC_EXTS = [...WORD_EXTS, ...PPT_EXTS, ...PDF_EXTS];
const MAX_EXTRACTED_CHARS = 6000; // keeps the prompt bounded regardless of how many/how large the winning tier's files are

const extractArtifactText = async (artifact) => textExtract.extractTextFromFile(artifact.attachmentPath, artifact.type);

// Caps buildDesignText (planConsistency.js's input).
const MAX_TOTAL_CHARS = 12000;

// buildWholePlanContentText (the 实施 AI score/review input) budgets per
// part: the design -- there only for its objectives -- gets at most
// WHOLE_DESIGN_MAX_CHARS, and the 课时 share the rest of WHOLE_MAX_CHARS
// fairly (fairShare). A single cap on the joined text once let a long design
// fill all 12000 characters, so not one 课时's 实施记录 reached the model and
// a well-documented plan scored 0 for "no 实施 evidence" (plan 188).
const WHOLE_MAX_CHARS = 40000;
const WHOLE_DESIGN_MAX_CHARS = 10000;
const WHOLE_MIN_LESSON_CHARS = 1000;

const clip = (text, max, note = "……（内容过长，已截断）") =>
  text.length > max ? `${text.slice(0, max)}\n${note}` : text;

// Splits `budget` across `texts` water-filling style: a text shorter than its
// equal share keeps all of it and leaves the remainder to the longer ones, so
// every text gets at least min(its length, budget / count).
const fairShare = (texts, budget) => {
  const caps = new Array(texts.length).fill(0);
  let left = budget;
  const order = texts.map((_, i) => i).sort((a, b) => texts[a].length - texts[b].length);
  order.forEach((idx, k) => {
    const share = Math.floor(left / (order.length - k));
    caps[idx] = Math.min(texts[idx].length, share);
    left -= caps[idx];
  });
  return texts.map((t, i) => clip(t, caps[i]));
};

// How many pictures a .docx embeds -- for a Word file with no text, which
// teachers often use as a photo album of the lesson: saying so lets the model
// count it as photo evidence instead of an empty file.
const countDocxImages = async (filePath) => {
  try {
    const zip = await JSZip.loadAsync(await fs.promises.readFile(filePath));
    return Object.keys(zip.files).filter((n) => n.startsWith("word/media/") && !zip.files[n].dir).length;
  } catch (e) {
    return 0;
  }
};

// Picks the highest-precedence tier with at least one artifact present, and
// extracts as much of its files' text as fits in MAX_EXTRACTED_CHARS
// (truncating the last file included, if any, rather than dropping it
// entirely). Returns null if there are no artifacts at all.
const buildPrecedenceExtract = async (artifacts) => {
  const tiers = [
    // Word, PPT and PDF are read together (Word first), so a PDF next to a
    // Word file isn't skipped; photos/videos only when there's no document.
    {
      label: "文档（Word/PPT/PDF）",
      match: (a) => DOC_EXTS.includes((a.type || "").toLowerCase()),
      order: (a) => DOC_EXTS.indexOf((a.type || "").toLowerCase()),
    },
    { label: "照片", match: (a) => a.category === "图片" },
    { label: "视频", match: (a) => a.category === "视频" },
  ];
  for (const tier of tiers) {
    const matched = artifacts.filter(tier.match);
    if (tier.order) matched.sort((a, b) => tier.order(a) - tier.order(b));
    if (matched.length === 0) continue;

    const parts = [];
    let used = 0;
    for (const artifact of matched) {
      const text = (await extractArtifactText(artifact) || "").trim();
      if (!text) {
        const type = (artifact.type || "").toLowerCase();
        const images = WORD_EXTS.includes(type) ? await countDocxImages(artifact.attachmentPath) : 0;
        if (images > 0) parts.push(`【${artifact.attachmentName}】\n（该文件没有文字内容，包含 ${images} 张图片。）`);
        else if (PDF_EXTS.includes(type)) parts.push(`【${artifact.attachmentName}】\n（该 PDF 没有文字内容，可能是扫描件或图片。）`);
        continue;
      }
      const remaining = MAX_EXTRACTED_CHARS - used;
      if (remaining <= 0) break;
      const slice = text.length > remaining ? `${text.slice(0, remaining)}……（内容过长，已截断）` : text;
      parts.push(`【${artifact.attachmentName}】\n${slice}`);
      used += slice.length;
    }
    return { tierLabel: tier.label, matchedCount: matched.length, extractedCount: parts.length, text: parts.join("\n\n") };
  }
  return null;
};

const buildBasicInfoLines = (plan) => {
  const lines = [];
  lines.push(`课程标题：${plan.title || ""}`);
  if (plan.theme) lines.push(`乡土主题：${plan.theme}`);
  if (plan.grade) lines.push(`年级：${plan.grade}`);
  if (plan.studentCount) lines.push(`学生人数：${plan.studentCount}`);
  if (plan.instructorName) lines.push(`执教人：${plan.instructorName}`);
  if (plan.plannedLessonCount) lines.push(`预计课时：${plan.plannedLessonCount}`);
  // Locality anchor for the AI agent's theme/locality-first framing (see
  // review.controller.js's AI_REVIEW_SYSTEM_PROMPT and chat.controller.js's
  // COPILOT_SYSTEM_PROMPT) -- only present when the caller loaded `plan`
  // with the Teacher->School include (createAiReview, copilotActions.js's get_plan_details).
  if (plan.Teacher?.School?.address) lines.push(`学校/地区：${plan.Teacher.School.address}`);
  return lines;
};

// AI readings of uploaded pictures (artifact_transcripts, imported by
// scripts/importImageTranscripts.js): the handwriting on worksheets and
// student essays, chat screenshots' text, and what class photos show. Slides
// and plain object photos are left out -- teaching material, not evidence of
// what students did. Student work first, so the cap trims photos before
// handwriting; a picture uploaded twice is read once.
const TRANSCRIPT_KINDS = { worksheet: "学习单", student_work: "学生作品", chat_screenshot: "聊天截图", class_photo: "课堂照片" };
const TRANSCRIPT_ORDER = ["worksheet", "student_work", "chat_screenshot", "class_photo"];
const TRANSCRIPT_MAX_CHARS = 8000;
const TRANSCRIPT_HEADING = "以下是已上传图片的内容识读（AI 读图所得；手写内容为学生或师生本人所写，照片描述为画面所见）：";

const transcriptEntry = (artifact, t) => {
  const label = `【${artifact.attachmentName}】（${TRANSCRIPT_KINDS[t.kind]}）`;
  const desc = (t.description || "").trim();
  const hand = (t.handwritten || "").trim();
  const printed = (t.printed || "").trim();
  if (t.kind === "class_photo") return `${label}画面：${desc}`;
  const body = [desc && `画面：${desc}`, hand && `手写内容：\n${hand}`, t.kind === "chat_screenshot" && printed && `截图文字：\n${printed}`];
  return [label, ...body.filter(Boolean)].join("\n");
};

// Pure: artifacts + their transcripts (by artifactId) -> lines (or []).
const transcriptLines = (artifacts, transcripts, max = TRANSCRIPT_MAX_CHARS) => {
  const byId = new Map(transcripts.map((t) => [String(t.artifactId), t]));
  const seen = new Set();
  const entries = [];
  for (const a of artifacts) {
    const t = byId.get(String(a.id));
    if (!t || !TRANSCRIPT_KINDS[t.kind] || seen.has(t.contentHash)) continue;
    seen.add(t.contentHash);
    entries.push({ rank: TRANSCRIPT_ORDER.indexOf(t.kind), text: transcriptEntry(a, t) });
  }
  if (!entries.length) return [];
  entries.sort((x, y) => x.rank - y.rank);
  const out = [];
  let used = 0;
  for (const e of entries) {
    if (used >= max) {
      out.push(`……（另有 ${entries.length - out.length} 张图片的识读内容因篇幅略去）`);
      break;
    }
    const text = used + e.text.length > max ? `${e.text.slice(0, max - used)}……（已截断）` : e.text;
    out.push(text);
    used += text.length;
  }
  return [`\n${TRANSCRIPT_HEADING}`, out.join("\n\n")];
};

const loadTranscripts = async (artifacts) => {
  const ids = artifacts.filter((a) => a.category === "图片").map((a) => a.id);
  if (!ids.length || !db.artifactTranscript) return [];
  try {
    return await db.artifactTranscript.findAll({ where: { artifactId: ids } });
  } catch (e) {
    console.error("读取图片识读内容失败。", e.message);
    return [];
  }
};

const appendArtifactSection = async (lines, artifacts, introLine, listIntro) => {
  lines.push(introLine);
  lines.push(listIntro);
  for (const a of artifacts) {
    lines.push(`- [${a.category}] ${a.attachmentName}${a.description ? "：" + a.description : ""}`);
  }
  const extract = await buildPrecedenceExtract(artifacts);
  if (extract && extract.text) {
    lines.push(`\n以下是优先级最高的一类已上传文件（${extract.tierLabel}，共 ${extract.matchedCount} 个，已提取 ${extract.extractedCount} 个的文字内容）：`);
    lines.push(extract.text);
  }
  lines.push(...transcriptLines(artifacts, await loadTranscripts(artifacts)));
};

// One lesson's 实施记录 content -- shared by buildPlanContentText's
// single-lesson branch and buildWholePlanContentText's per-lesson loop.
// transformRecord (optional) rewrites the online 实施记录's text -- the
// 实施 scoring inputs use it to mark or drop passages copied from the design
// (designOverlap.js); 支撑材料 are never touched.
const buildLessonExecutionLines = async (plan, lessonIndex, artifacts, transformRecord) => {
  const lines = [];
  lines.push(`\n本次内容针对第 ${lessonIndex} 课时的乡土课程实施记录。`);

  const record = findExecutionRecord(plan, lessonIndex);
  const hasRecord = hasAnswerContent(record);
  if (hasRecord) {
    try {
      const buffer = await dynamicDocGenerator.generateDoc({
        docTitle: `课时实施记录 · 第${lessonIndex}课时`,
        schema: plan.ExecutionTemplateVersion ? plan.ExecutionTemplateVersion.schemaJson : { sections: [] },
        answers: record,
      });
      const docText = await textExtract.extractDocxTextFromBuffer(buffer);
      lines.push("以下是该课时的实施记录（在线填写，优先参考）：");
      lines.push(docText ? (transformRecord ? transformRecord(docText) : docText) : "（文档内容为空）");
    } catch (e) {
      console.error("构建课时内容摘要：生成课时实施记录文档失败。", e.message);
    }
  }

  if (artifacts && artifacts.length > 0) {
    await appendArtifactSection(lines, artifacts, "", hasRecord ? "补充上传的支撑材料：" : "该课时已上传的支撑材料：");
  } else if (!hasRecord) {
    lines.push("该课时暂无实施记录或已上传的支撑材料文件。");
  }
  return lines;
};

// The whole design section's content -- shared by buildPlanContentText's
// design branch and buildWholePlanContentText. Now includes 分课时设计 (via
// dynamicDocGenerator's shared trailingChildren builder), which the design
// AI review previously omitted entirely.
const buildDesignLines = async (plan, artifacts) => {
  const lines = [];
  if (plan.planFormData) {
    try {
      const buffer = await dynamicDocGenerator.generateDoc({
        docTitle: "乡土课程设计方案",
        schema: plan.PlanTemplateVersion ? plan.PlanTemplateVersion.schemaJson : { sections: [] },
        answers: plan.planFormData,
        trailingChildren: dynamicDocGenerator.buildLessonDesignTrailingChildren(plan),
      });
      const docText = await textExtract.extractDocxTextFromBuffer(buffer);
      lines.push("\n以下是该课程设计方案文档内容：");
      lines.push(docText || "（文档内容为空）");
    } catch (e) {
      console.error("构建课程内容摘要：生成课程设计文档失败，回退为原始表单数据。", e.message);
      lines.push("\n以下是该课程设计方案的在线填写内容（JSON）：");
      lines.push(JSON.stringify(plan.planFormData, null, 2));
    }
  } else if (artifacts && artifacts.length > 0) {
    await appendArtifactSection(lines, artifacts, "", "该课程设计未使用在线表单填写，已上传的课程设计文件：");
  } else {
    lines.push("\n该课程设计暂无在线表单内容或上传文件。");
  }
  return lines;
};

// Renders the same plain-text summary of a plan (or one of its lessons) that
// review.controller.js's AI-review prompt sends the model -- basic info,
// then whichever of {online-filled record rendered to a doc and extracted,
// uploaded artifacts' own extracted text} is actually available, in that
// order of preference, matching exactly what a human reader would
// download/preview.
async function buildPlanContentText(plan, lessonIndex, artifacts) {
  const lines = buildBasicInfoLines(plan);
  if (lessonIndex) {
    lines.push(...(await buildLessonExecutionLines(plan, lessonIndex, artifacts)));
  } else {
    lines.push(...(await buildDesignLines(plan, artifacts)));
  }
  return lines.join("\n");
}

// The combined 设计+实施 content behind 实施/整体点评's AI review ("AI review
// on both sections") -- design content plus every lesson's execution
// content, each lesson rendered even with no content (buildLessonExecutionLines
// already degrades to a "暂无..." line, keeping lesson numbering intact).
// Design text in full (for matching copies) and every 课时's 实施 content,
// with each online 实施记录 passed through recordFor(matcher) -> transform.
async function loadExecutionPieces(plan, recordFor) {
  const head = buildBasicInfoLines(plan).join("\n");
  const designArtifacts = plan.planFormData
    ? []
    : await db.artifact.findAll({ where: { planId: plan.id, lessonIndex: null } });
  const designFull = (await buildDesignLines(plan, designArtifacts)).join("\n");
  const markCopied = designOverlap.buildMatcher(designFull);

  const lessons = Array.isArray(plan.planFormData && plan.planFormData.lessons) ? plan.planFormData.lessons : [];
  const lessonCount = plan.plannedLessonCount || lessons.length || 0;
  const out = [];
  for (let i = 1; i <= lessonCount; i += 1) {
    const lessonArtifacts = await db.artifact.findAll({ where: { planId: plan.id, lessonIndex: i } });
    let note = "";
    const body = await buildLessonExecutionLines(plan, i, lessonArtifacts, (text) => {
      const r = recordFor(markCopied, text);
      note = r.note || "";
      return r.text;
    });
    const hasContent = !(body.length && /该课时暂无实施记录或已上传的支撑材料/.test(body[body.length - 1]));
    out.push({ index: i, hasContent, text: [`\n—— 第${dynamicDocGenerator.lessonOrdinal(i)}课时 ——`, ...(note ? [note] : []), ...body].join("\n") });
  }
  return { head, designFull, lessons: out };
}

// Copied design passages, marked for the 实施 review (with a note saying how
// much of the 课时's record repeats the design).
const markForReview = (markCopied, text) => {
  const r = markCopied(text);
  return { text: r.text, note: r.copiedRatio >= designOverlap.NOTE_MIN_RATIO ? designOverlap.overlapNote(r.copiedRatio) : "" };
};

// For the 实施 score's evidence step, copied passages are left out entirely:
// marked, the model still quoted them as evidence.
const OMITTED = "〔此处与设计方案重合的文字已略去〕";
const dropForScoring = (markCopied, text) => {
  const marked = markCopied(text).text;
  const re = new RegExp(`${designOverlap.OPEN}[\\s\\S]*?${designOverlap.CLOSE.replace("/", "\\/")}`, "g");
  return { text: marked.replace(re, OMITTED) };
};

async function buildWholePlanContentText(plan) {
  const { head, designFull, lessons } = await loadExecutionPieces(plan, markForReview);
  const design = clip(designFull, WHOLE_DESIGN_MAX_CHARS, "……（设计方案内容过长，已截断；以下为各课时实施内容）");
  const lessonTexts = lessons.map((l) => l.text);
  const lessonBudget = Math.max(WHOLE_MAX_CHARS - head.length - design.length, lessons.length * WHOLE_MIN_LESSON_CHARS);
  return [head, design, ...fairShare(lessonTexts, lessonBudget)].join("\n");
}

// The 实施 score's input (executionEvidence.js): the basic info and each
// 课时 on its own -- { head, lessons: [{ index, hasContent, text }] } --
// with copied design passages left out. Each 课时 goes to its own call, so
// each is only capped at LESSON_SCORING_MAX_CHARS.
const LESSON_SCORING_MAX_CHARS = 20000;
async function buildExecutionParts(plan) {
  const { head, lessons } = await loadExecutionPieces(plan, dropForScoring);
  return { head, lessons: lessons.map((l) => ({ ...l, text: clip(l.text, LESSON_SCORING_MAX_CHARS) })) };
}

// Just the design (basic info + 课程设计方案 incl. 分课时设计), bounded the
// same as buildWholePlanContentText -- for planConsistency.js, which checks
// the design against itself and has no use for the 实施记录.
async function buildDesignText(plan) {
  const lines = buildBasicInfoLines(plan);
  lines.push(...(await buildDesignLines(plan, [])));
  const text = lines.join("\n");
  return text.length > MAX_TOTAL_CHARS ? `${text.slice(0, MAX_TOTAL_CHARS)}\n……（内容过长，已截断）` : text;
}

const REVIEWER_TYPE_LABELS ={ ai: "AI点评", expert: "专家点评", admin: "管理员点评" };

// Mirrors review-list.component.js's sectionLabel, minus the sectionLabels
// map it resolves a heading-parsed template's auto-generated anchor keys
// ("S0"/"S1"/...) through -- that map is built client-side from the plan's
// own template schema and isn't available here, so those fall back to their
// raw key, which is still legible enough for an LLM prompt even if not as
// polished as the UI's own label.
const basicSectionLabel = (sectionKey, lessonIndex) => {
  if (!sectionKey) return "整体";
  if (sectionKey === "LESSON_DESIGN") return `分课时设计·第${lessonIndex || ""}课时`;
  if (sectionKey === "EXECUTION_RECORD") return `实施记录·第${lessonIndex || ""}课时`;
  if (sectionKey === "IMPLEMENTATION_OVERALL") return "实施整体";
  return sectionKey;
};

// Bounds how much review history a prompt carries -- both by entry count and
// by total rendered length -- so a plan with a long review history doesn't
// blow up the AI-review prompt's token budget the way MAX_TOTAL_CHARS
// already bounds buildWholePlanContentText's own content. Keeps the most
// recent entries (in chronological order) when the count cap trims anything,
// since recent feedback is more likely to still be actionable than old.
const REVIEW_HISTORY_MAX_ENTRIES = 20;
const REVIEW_HISTORY_MAX_CHARS = 4000;

// Renders every existing review on a plan as plain text, so a new AI-review
// request is aware of what's already been said -- by human experts and by
// its own prior runs -- instead of writing as if from a blank slate every
// time (see review.controller.js#createAiReview, which appends this to
// whichever content text it already built). Deliberately plan-wide rather
// than scoped to the requesting AI review's own section: a design-aggregate
// review benefits from knowing what a segment reviewer already flagged on
// WHAT·项目简介, for instance, not just prior 整体 comments.
async function buildReviewHistoryText(planId) {
  const reviews = await db.review.findAll({
    where: { planId, status: "submitted" },
    order: [["createdAt", "ASC"]],
    limit: REVIEW_HISTORY_MAX_ENTRIES,
  });
  if (reviews.length === 0) return "";

  const lines = [
    "\n以下是该课程设计此前收到的全部点评记录（含历史版本，按时间顺序），请参考、避免重复此前已提出的意见，并可在此基础上继续深入：",
  ];
  for (const r of reviews) {
    const typeLabel = REVIEWER_TYPE_LABELS[r.reviewerType] || r.reviewerType;
    const sectionLabel = basicSectionLabel(r.sectionKey, r.lessonIndex);
    const time = r.createdAt ? new Date(r.createdAt).toLocaleString("zh-cn") : "";
    const scoreNote = r.score !== null && r.score !== undefined ? `，评分：${r.score}` : "";
    lines.push(`- [${typeLabel} · ${sectionLabel} · ${time}${scoreNote}]\n  ${r.content}`);
  }

  const text = lines.join("\n");
  return text.length > REVIEW_HISTORY_MAX_CHARS ? `${text.slice(0, REVIEW_HISTORY_MAX_CHARS)}\n……（历史点评过多，已截断）` : text;
}

module.exports = {
  fairShare,
  buildPlanContentText,
  buildWholePlanContentText,
  buildExecutionParts,
  OMITTED,
  transcriptLines,
  buildDesignText,
  buildReviewHistoryText,
};
