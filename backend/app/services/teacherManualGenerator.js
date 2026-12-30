// Generates the teacher-facing manual (.docx) for 乡土智课系统, entirely
// on the fly from a hardcoded outline -- there is no source .docx this
// reads from, unlike dynamicDocGenerator.js's template-driven rendering.
// Content here describes real, current app behavior (button labels, confirm
// dialogs, status values, etc.) captured from the actual components/
// controllers at the time this was written -- see teacherManual.controller.js
// for the two ways it's surfaced to an admin (plain download, or publish
// into 学习资源库 as a 使用指南/教师手册 topic so teachers can find it
// themselves). Keep this file (not a one-off script) so the manual can be
// regenerated after a real UI/workflow change instead of silently going
// stale.
//
// Screenshots (see the screenshot() helper below) are real PNGs captured
// from a running instance by scripts/captureManualScreenshots.js (Playwright,
// a devDependency, never present in the production image) against real
// existing accounts and real existing content on that server (see
// scripts/prepareManualScreenshotState.js), checked into
// assets/manual-screenshots/ -- generation here only ever *reads* whatever
// is on disk at request time, it never launches a browser itself.
const fs = require("fs");
const path = require("path");
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  ShadingType,
  TableLayoutType,
  Bookmark,
  InternalHyperlink,
  UnderlineType,
  ImageRun,
} = require("docx");

const GREEN = "1F4E2C";
const GRAY = "555555";
const RED = "B03A2E";
const MUTED = "666666";
const HEADER_SHADE = "E7EFE9";
const LINK_COLOR = "0563C1"; // Word's own default hyperlink theme color

// Every H1/H2 heading gets its own auto-generated bookmark id and a
// tocEntries[] entry as a side effect of being created (see registerHeading
// below) -- the 目录 (table of contents, spliced in near the top once the
// whole document has been built, see tocInsertIndex) and 索引 (the back-
// matter index, whose entries link to a heading via its *exact* text, see
// bmFor) both read off this single list instead of a hand-maintained
// id map, so a heading's wording can't drift out of sync with what the TOC/
// index actually link to.
let bmSeq = 0;
const tocEntries = [];
const registerHeading = (level, text) => {
  const id = `bm${++bmSeq}`;
  tocEntries.push({ level, text, id });
  return id;
};

// Looks up the bookmark id for a heading by its exact text -- used when
// building 索引's term -> location links. Throws at generation time (rather
// than silently linking nowhere) if a heading's wording here and the text
// passed to h1()/h2() above ever drift apart.
const bmFor = (headingText) => {
  const entry = tocEntries.find((e) => e.text === headingText);
  if (!entry) throw new Error(`teacherManualGenerator: no heading found for index entry "${headingText}"`);
  return entry.id;
};

// A4 usable width at the default 1440-twip (1in) margins on every side
// (11906 page width - 2*1440, see server-verified default in
// Packer.toBuffer's own pgSz/pgMar output) minus a deliberate safety margin
// -- tables are sized a bit narrower than the exact usable width, not flush
// against it, so column borders never visually crowd the page margin even
// under a viewer that rounds/renders slightly differently than Word.
const PAGE_MARGIN = 1440;
const TABLE_WIDTH = 8500;

const children = [];
const push = (...items) => children.push(...items);

const title = (text) =>
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ text, bold: true, size: 60, color: GREEN })],
  });

const subtitle = (text) =>
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 200 },
    children: [new TextRun({ text, bold: true, size: 40 })],
  });

const centeredMuted = (text) =>
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 400 },
    children: [new TextRun({ text, size: 22, color: MUTED })],
  });

// Explicit spacing (in twips, 240 = 12pt) on every heading/body paragraph
// rather than relying on Word's own built-in Heading1/2/3 style defaults --
// those vary noticeably between Word/LibreOffice/WPS, so pinning them here
// keeps the same visual rhythm (a clear gap above each heading, a tighter
// one below it before the body text starts) in every viewer. First heading
// of each chapter also carries pageBreakBefore so every "一、二、三..."
// chapter starts on its own page, without a separate explicit PageBreak
// paragraph between every section.
//
// Every heading's text is wrapped in a Bookmark (registerHeading -- see
// above) instead of being passed as a plain `text` shorthand, so 目录/索引
// can link straight to it via InternalHyperlink.
const h1 = (text) => {
  const id = registerHeading(1, text);
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    pageBreakBefore: true,
    spacing: { after: 240 },
    children: [new Bookmark({ id, children: [new TextRun(text)] })],
  });
};
const h2 = (text) => {
  const id = registerHeading(2, text);
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 320, after: 160 },
    children: [new Bookmark({ id, children: [new TextRun(text)] })],
  });
};

const p = (text) => new Paragraph({ text, spacing: { after: 160 } });

const bulletItem = (text) => new Paragraph({ text, bullet: { level: 0 }, spacing: { after: 100 } });

const numberedItem = (text, n) =>
  new Paragraph({ text: `${n}. ${text}`, indent: { left: 360 }, spacing: { after: 100 } });

const note = (text) =>
  new Paragraph({
    spacing: { after: 160 },
    children: [new TextRun({ text: `提示：${text}`, italics: true, color: GRAY })],
  });

const warn = (text) =>
  new Paragraph({
    spacing: { after: 160 },
    children: [new TextRun({ text: `注意：${text}`, bold: true, color: RED })],
  });

const italicLine = (text) =>
  new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text, italics: true })] });

const spacer = () => new Paragraph({ text: "" });

// Info table with a shaded, bold header row, fixed to TABLE_WIDTH (safely
// inside the page margins -- see above) with FIXED layout so a viewer can't
// widen it past that based on content, plus a little cell padding so text
// never touches the border. `ratios` (optional, same length as `headers`)
// gives proportional column widths instead of an even split -- most tables
// here pair a short label column with a much longer description column, and
// an even split either cramps the label or leaves the description column
// wrapping far more than it needs to.
const table = (headers, rows, ratios) => {
  const weights = ratios || headers.map(() => 1);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const colWidths = weights.map((w) => Math.floor((TABLE_WIDTH * w) / totalWeight));
  // Rounding from the floor() above can leave a few stray twips short of
  // TABLE_WIDTH -- folded into the last column so the declared per-cell
  // widths always sum to exactly the table's own declared width.
  colWidths[colWidths.length - 1] += TABLE_WIDTH - colWidths.reduce((a, b) => a + b, 0);

  const cellBorders = {
    top: { style: BorderStyle.SINGLE, size: 2, color: "BBBBBB" },
    bottom: { style: BorderStyle.SINGLE, size: 2, color: "BBBBBB" },
    left: { style: BorderStyle.SINGLE, size: 2, color: "BBBBBB" },
    right: { style: BorderStyle.SINGLE, size: 2, color: "BBBBBB" },
  };
  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (text, i) =>
        new TableCell({
          width: { size: colWidths[i], type: WidthType.DXA },
          shading: { type: ShadingType.CLEAR, fill: HEADER_SHADE },
          borders: cellBorders,
          children: [new Paragraph({ children: [new TextRun({ text, bold: true })] })],
        })
    ),
  });
  const bodyRows = rows.map(
    (row) =>
      new TableRow({
        children: row.map(
          (text, i) =>
            new TableCell({
              width: { size: colWidths[i], type: WidthType.DXA },
              borders: cellBorders,
              children: [new Paragraph({ text: String(text) })],
            })
        ),
      })
  );
  return new Table({
    width: { size: TABLE_WIDTH, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    rows: [headerRow, ...bodyRows],
  });
};

// PNG width/height sit at fixed byte offsets (16/20, both 4-byte
// big-endian) right after the 8-byte signature + IHDR chunk header --
// reading them directly avoids pulling in an image-dimensions dependency
// just for this one, PNG-only, need (captureManualScreenshots.js only ever
// produces PNGs).
const readPngDimensions = (buffer) => {
  const isPng = buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a;
  if (!isPng) throw new Error("not a PNG file");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};

const SCREENSHOT_DIR = path.join(__dirname, "..", "..", "assets", "manual-screenshots");
// 560px ~= 5.83in at the standard 96dpi docx.js assumes for ImageRun's plain
// pixel width/height -- comfortably inside TABLE_WIDTH's own "safely inside
// the page margins" usable-width budget (see its own comment above).
const SCREENSHOT_DISPLAY_WIDTH = 560;
// 420px ~= 4.375in -- a second, independent cap on the *other* dimension.
// Width alone isn't enough: a tall/narrow capture (欣欣小助手's portrait panel,
// 360x520 natively) stays comfortably under SCREENSHOT_DISPLAY_WIDTH on
// width but would still render ~5.4in tall at that width, often forcing it
// onto a page of its own. Whichever bound is tighter wins (see the scale
// computation below), so every screenshot -- whatever its native aspect
// ratio -- ends up sized to actually sit within a page alongside its own
// caption and the surrounding text, not just technically inside the left/
// right margins.
const SCREENSHOT_MAX_HEIGHT = 420;

// Embeds assets/manual-screenshots/<name>.png (captured by
// scripts/captureManualScreenshots.js -- see this file's header comment) at
// its natural aspect ratio, scaled down to SCREENSHOT_DISPLAY_WIDTH, with an
// optional italic caption underneath. Missing files are skipped silently
// (just a console.warn, not a thrown error) rather than failing the whole
// generation -- a manual with a few not-yet-captured screenshots is still
// far more useful than no manual at all, and this runs on every admin
// download/publish request, not just in a controlled build step.
const screenshot = (name, caption) => {
  const filePath = path.join(SCREENSHOT_DIR, `${name}.png`);
  if (!fs.existsSync(filePath)) {
    console.warn(
      `teacherManualGenerator: screenshot "${name}.png" not found -- run scripts/captureManualScreenshots.js to generate it. Skipping.`
    );
    return [];
  }
  const buffer = fs.readFileSync(filePath);
  let width;
  let height;
  try {
    ({ width, height } = readPngDimensions(buffer));
  } catch (e) {
    console.warn(`teacherManualGenerator: "${name}.png" isn't a readable PNG (${e.message}). Skipping.`);
    return [];
  }
  const scale = Math.min(1, SCREENSHOT_DISPLAY_WIDTH / width, SCREENSHOT_MAX_HEIGHT / height);
  const displayWidth = Math.round(width * scale);
  const displayHeight = Math.round(height * scale);
  const items = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 80, after: caption ? 40 : 160 },
      children: [new ImageRun({ data: buffer, transformation: { width: displayWidth, height: displayHeight } })],
    }),
  ];
  if (caption) {
    items.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 160 },
        children: [new TextRun({ text: caption, italics: true, size: 18, color: MUTED })],
      })
    );
  }
  return items;
};

// ============================================================
// 封面
// ============================================================
push(
  title("乡土智课系统"),
  subtitle("教师使用手册"),
  spacer(),
  centeredMuted("适用对象：教师用户　|　文档版本：2026 年 9 月")
);

// 目录 (see the very end of this file, after every heading has registered
// itself) is spliced in right here -- after the cover page, before 前言 --
// once its entries are actually known.
const tocInsertIndex = children.length;

// ============================================================
// 前言
// ============================================================
push(
  h1("前言"),
  p(
    "本手册面向「乡土智课系统」（乡土课程项目实施与案例分享系统）的教师用户，" +
      "介绍课程设计与实施全流程中最常用的功能：创建、编辑、保存、提交、上传、下载、删除课程设计，" +
      "专家评审与 AI 点评的查看方式，点评历史与轨迹，AI 讨论，AI 聊天助手「欣欣小助手」（含代办操作），" +
      "课程实施阶段的支撑材料与课程总结材料管理、模板更新后的迁移流程，以及供管理员维护学校名录的「学校管理」。"
  ),
  p("本手册所有界面文案、按钮名称均以系统当前实际界面为准；如系统后续升级，个别措辞可能略有差异。"),
  h2("常用导航入口"),
  table(
    ["菜单名称", "说明"],
    [
      ["我的乡土课程", "仅教师可见。教师本人创建的全部课程设计列表，是创建/编辑/提交/删除课程设计的主要入口；课程设计达到 5 个及以上时，列表上方会出现按标题搜索与年份/年级/主题筛选。"],
      ["全部乡土课程", "教师与管理员可见；未登录的访客也可只读浏览（只含已提交且未停用的课程设计）。按「学年学期 → 学校 → 教师」层级展示的全部课程设计；上方可按教师姓名、学校、主题与点评状态筛选，设置了任一筛选时点击「清除筛选」可一键恢复全部。"],
      ["待点评案例", "仅专家可见。已提交、等待点评的课程设计列表。"],
      ["学习资源库", "所有人可见，无需登录也可浏览。按分类/主题组织的共享学习材料，参见本手册「学习资源库」一章。"],
      ["教师分享", "全体登录用户可见。教师围绕管理员设定的话题分享观点与经验（可附 Word 文档、课件等文件），参见本手册末章。"],
      ["学校管理", "仅管理员与超级管理员可见。维护全部学校：添加、编辑、从 Excel 批量导入；删除学校仅限超级管理员。参见本手册「学校管理」一章。"],
      ["课程案例库", "登录用户可见的优秀案例展示页，只收录被管理员设为「优秀案例」、已提交（非草稿）且未停用的课程设计。"],
      ["欣欣小助手", "右下角带「Ai」字样图标的绿色圆形悬浮按钮，任意页面均可打开，可答疑也可代办操作，参见本手册「AI 聊天助手」一章。"],
      [
        "EN / 中文",
        "导航栏右侧的语言切换（地球图标）。系统按浏览器语言自动选择界面语言：中文浏览器显示中文，其他语言的浏览器（如在海外使用）显示英文；" +
          "点击可在中文与英文之间切换，选择会被记住。切换只影响按钮、提示等界面文字，课程设计内容、点评与 AI 回复保持原样。",
      ],
    ],
    [1, 3]
  ),
  spacer(),
  ...screenshot("nav-bar", "顶部导航栏"),
  h2("在手机上使用"),
  p(
    "在电脑上，「全部乡土课程」、课程设计详情页、「学习资源库」和「教师分享」都是左侧目录、右侧内容的左右布局。" +
      "在手机等窄屏设备上，这些页面改为一次只显示一个：先显示目录，点击其中一项后才显示对应内容。"
  ),
  bulletItem("「全部乡土课程」：先显示「学年学期 → 学校 → 教师」目录，点击教师后显示该教师的课程设计。"),
  bulletItem("课程设计详情页：先显示「计划 / 实施 / 总结」目录，点击某个板块（如「基本信息」「WHY」「课时 1 → 实施记录」）后显示该板块。"),
  bulletItem("「学习资源库」：先显示分类/主题目录，点击主题下的标签页后显示对应内容。"),
  bulletItem("「教师分享」：先显示话题目录，点击话题即在右侧以卡片列出该话题下的全部分享，点击某条分享后显示其内容。"),
  bulletItem(
    "内容上方有一条显示当前位置的横条（如「‹ WHY · 学习目标」），点击它或使用手机的「返回」手势即可回到目录；" +
      "回到目录不会丢失尚未保存的修改。"
  ),
  bulletItem("从课程设计详情页点击「返回」，会回到之前所在的列表位置，例如刚才查看的教师课程列表。"),
  ...screenshot("mobile-explorer", "手机上的课程设计详情页：先显示目录，点击板块后显示内容")
);

// ============================================================
// 1. 创建课程设计
// ============================================================
push(
  h1("一、创建课程设计"),
  p(
    "在「我的乡土课程」页面点击左上角的「新增乡土课程」按钮，系统会立即创建一份空白课程设计并直接进入其详情页，" +
      "无需先填写任何表单。"
  ),
  numberedItem("进入「我的乡土课程」（导航栏）。", 1),
  numberedItem("点击「新增乡土课程」按钮。", 2),
  numberedItem("系统自动生成标题为「未命名课程设计」的新课程设计，并跳转到其详情页面。", 3),
  numberedItem("在详情页的「基本信息」中补充真实的标题、乡土主题、年级、年份、学季、结束日期、学生人数、执教人、预计课时等信息。", 4),
  spacer(),
  ...screenshot("plans-list", "「我的乡土课程」列表 -- 左上角「新增乡土课程」按钮，旁边是「回收站」"),
  note(
    "新课程设计默认采用「在线填写」模式（planMode=online），即通过页面表单直接填写 WHY/WHAT/HOW 各部分及分课时设计；" +
      "也可以改为「上传文件」模式，通过上传已经填好的 Word 文档来提供内容（详见「五、上传文件」）。"
  ),
  p(
    "如果希望先在电脑上用 Word 离线填写，可以在「我的乡土课程」页面点击「乡土课程设计方案模版」或「乡土课程实施记录模版」的" +
      "下载/预览按钮，获取当前启用模板的空白 .docx 文件，填写完成后再通过「上传」功能导入系统。"
  )
);

// ============================================================
// 2. 删除课程设计
// ============================================================
push(
  h1("二、删除与恢复课程设计（回收站）"),
  p("在课程设计卡片上点击「删除」按钮（教师仅可删除本人名下的课程设计，管理员可删除任意课程设计）。"),
  p(
    "删除后，课程设计不会立即消失，而是移入「回收站」并保留 30 天：期间它不会出现在任何列表中，" +
      "但其全部内容、支撑材料与点评记录都完整保留。"
  ),
  numberedItem("在「我的乡土课程」页面点击「新增乡土课程」旁的「回收站」按钮（回收站非空时按钮显示为红色，并带有课程设计数量；为空时显示为灰色）。", 1),
  numberedItem("在回收站列表中找到要找回的课程设计，点击「恢复」——它会连同附件与点评一并回到「我的乡土课程」。", 2),
  numberedItem("确定不再需要时，也可以点击「永久删除」立即彻底删除。", 3),
  spacer(),
  ...screenshot("plans-trash", "「回收站」页面 -- 每条记录显示删除时间与剩余天数，可「恢复」或「永久删除」"),
  warn(
    "回收站中的课程设计超过 30 天后会被系统自动永久删除；在回收站中点击「永久删除」也会立即彻底删除。" +
      "永久删除会连同该课程设计下的全部支撑材料与点评记录一起删除，且无法撤销，请谨慎操作。"
  ),
  p(
    "如果只是暂时不希望该课程设计出现在列表或案例库中，但不想永久删除，可以请管理员使用「停用」功能——" +
      "停用不会删除任何内容，只是隐藏该课程设计并暂时锁定教师的编辑权限，管理员可随时重新启用。"
  )
);

// ============================================================
// 3. 保存
// ============================================================
push(
  h1("三、保存（保存草稿）"),
  p(
    "课程设计详情页顶部（课程标题栏右上角）有一组「保存草稿」与「提交待点评」按钮，该标题栏固定在页面顶部，滚动时始终可见。" +
      "这组按钮统一作用于所有可在线填写的部分——「基本信息」、WHY/WHAT/HOW 对应板块、每个课时的「分课时设计」和「实施记录」——" +
      "点击一次即可保存所有板块中尚未保存的修改。"
  ),
  bulletItem("只有任一板块内容发生改动后，「保存草稿」按钮才可点击；按钮不可点击时，鼠标移到上面会提示「没有未保存的修改」。"),
  bulletItem("在左侧导航（手机上为目录）中切换板块不会丢失尚未保存的修改，可以连续修改多个板块后再统一点击一次「保存草稿」。"),
  bulletItem("点击「保存草稿」只会保存内容，不会改变课程设计的状态（草稿/已提交/已点评）。"),
  bulletItem("教师可以在提交之后继续编辑并保存——系统不会因为已提交而锁定内容，可随时补充完善。"),
  warn(
    "如果修改后未保存就尝试离开当前页面或关闭浏览器标签页，系统会弹出提示：" +
      "「有未保存的内容，确定要离开吗？」请留意该提示，避免内容丢失。"
  ),
  ...screenshot("save-submit-buttons", "页面顶部的「保存草稿」「提交待点评」按钮"),
  p(
    "标题栏右下角显示本课程设计的「完成度」，按已填写内容计算，分为三项：" +
      "「总体设计完成度」涵盖基本信息（占 20%）和课程设计 WHY/WHAT/HOW（占 80%）；「分课时设计完成度」是各课时分课时设计填写比例的平均值；" +
      "「实施完成度」是各课时实施填写比例的平均值，每个课时由实施记录（占 50%）和支撑材料（占 50%，该课时已上传任一文件即计满）组成。" +
      "鼠标移到上面可查看基本信息、课程设计各自的完成比例。完成度按上次保存的内容计算，点击「保存草稿」后更新；上传或删除支撑材料后会立即更新。" +
      "完成度只反映填写了多少，与 AI 打分无关：AI 打分把全部课时的内容放在一起整体评价，不会按课时平分分数。完成度仅作者本人、专家和管理员可见，其他教师浏览您的课程设计时看不到。"
  ),
  ...screenshot("plan-completion", "标题栏右下角的「设计完成度」与「实施完成度」")
);

// ============================================================
// 4. 提交
// ============================================================
push(
  h1("四、提交（提交待点评）"),
  p("填写完成后，点击页面顶部的「提交待点评」按钮（会同时保存所有未保存的修改），将课程设计的状态标记为「已提交」，以便专家/管理员进行点评。"),
  note("提交后，课程设计（含已上传的文件）对未登录的访客也公开：他们可在「全部乡土课程」中只读浏览。被管理员设为「优秀案例」的课程设计还会出现在「课程案例库」中。草稿不会公开，被管理员停用的课程设计也会被隐藏。"),
  bulletItem(
    "只填写了基本信息时，「提交待点评」按钮不可点击（按钮变灰并不表示已提交，状态仍为「草稿」）；" +
      "鼠标移到按钮上会提示：请先填写 WHY/WHAT/HOW、分课时设计或实施记录后再提交。"
  ),
  h2("状态说明"),
  table(
    ["界面显示", "说明"],
    [
      ["草稿", "课程设计的初始状态，教师仍在编辑中。"],
      ["已提交", "教师点击「提交待点评」后的状态，出现在专家的「待点评案例」列表中。"],
      [
        "已点评",
        "状态枚举中存在该值，但目前系统内暂无自动或手动将课程设计状态更新为「已点评」的操作——" +
          "是否已被点评，请以「基本信息」页面的「AI已设计点评」「AI已实施点评」「专家已点评」标签为准，不要依赖状态本身判断。",
      ],
    ],
    [1, 3]
  ),
  spacer(),
  note(
    "「提交待点评」按钮只在课程设计状态仍为「草稿」时显示；一旦提交，此按钮会消失（不是变灰禁用），" +
      "状态只会向前推进，不会因为再次编辑而退回「草稿」。"
  ),
  note("如果课程设计和实施记录都尚无任何内容，「提交待点评」按钮会保持不可点击状态，需要先填写内容。"),
  p("专家点击导航栏「待点评案例」，看到的正是各教师已提交（status=submitted）的课程设计列表。")
);

// ============================================================
// 5. 上传
// ============================================================
push(
  h1("五、上传"),
  p("系统中共有三类「上传」，分别对应不同内容，教师需要根据实际需求选择正确的上传入口，避免误覆盖已填写的内容。"),
  h2("1. 课程设计文件上传（覆盖 WHY/WHAT/HOW 及分课时设计）"),
  bulletItem("入口：课程设计详情页「课程设计文件」板块的「上传」区域。"),
  bulletItem("仅支持 .docx 文件；其他格式会提示「仅支持上传 .docx 文件。」"),
  warn(
    "上传前会弹出确认框：「上传新文件将覆盖当前课程设计方案的全部在线内容（WHY/WHAT/HOW 及分课时设计），" +
      "且无法撤销，确定继续吗？」——这是整份覆盖，不是合并，请务必确认文件内容无误后再上传。"
  ),
  p("系统会自动解析上传的 Word 文档内容，并按当前课程设计所使用的模板结构提取各字段，写入在线表单。"),
  ...screenshot("upload-dropzone", "「课程设计文件」上传区域（拖拽或点击上传）"),
  h2("2. 课程实施文件上传（覆盖某一课时的实施记录）"),
  bulletItem("入口：对应课时「实施记录」板块的「上传」区域，同样仅支持 .docx。"),
  warn(
    "确认提示为：「上传新文件将覆盖本课时当前的实施记录内容，且无法撤销，确定继续吗？」" +
      "只影响该课时自己的实施记录，不影响其他课时或课程设计部分。"
  ),
  h2("3. 支撑材料上传（执行阶段辅助材料，可多文件/整文件夹）"),
  p(
    "每个课时的「支撑材料」板块提供类似网盘的文件管理器，点击「上传」可一次选择多个文件，" +
      "点击「上传文件夹」可选择一个文件夹整体上传，也可以直接将文件或整个文件夹拖拽到面板中（上传文件夹时会保留原有的目录结构，空的子文件夹除外）。"
  ),
  bulletItem("对文件类型没有限制，也没有单文件大小限制。"),
  bulletItem(
    '若上传的文件与已有文件重名，会提示「"文件名" 已存在，是否替换？」，可选择替换或跳过；' +
      "上传或拖拽文件夹时若同名文件夹已存在，则会自动合并内容。"
  ),
  bulletItem("系统会依据扩展名自动识别文件类别（视频/图片/课件PPT等），仅用于图标展示，不影响存放位置。"),
  bulletItem(
    "上传过程中，面板上方会显示进度条、已上传/总大小、当前是第几个文件，以及按当前网速估算的剩余时间" +
      "（开始几秒后显示，网速变化时会随之更新）。大文件或网速较慢时上传可能需要较长时间，请耐心等待。"
  ),
  bulletItem(
    "上传期间即使长时间没有其他操作，也不会因超时而自动退出登录；上传结束后恢复正常的超时规则。" +
      "上传未完成时请勿关闭或刷新页面，否则上传会中断，浏览器也会先弹出提示确认。"
  ),
  ...screenshot("upload-progress", "上传进度：进度条、已上传/总大小与剩余时间"),
  note("支撑材料的详细管理方式（新建文件夹、移动、重命名等）见本手册「十三、执行阶段支撑材料管理」一章。")
);

// ============================================================
// 6. 下载
// ============================================================
push(
  h1("六、下载"),
  h2("课程设计文件 / 课程实施文件"),
  p(
    "在对应板块点击「下载」或「预览」：系统会根据当前在线内容实时生成一份 .docx 文件，" +
      "而不是读取某个固定存档，因此下载结果永远反映最新保存的内容。「预览」会在新标签页中将文档转换为网页形式直接查看，" +
      "无需下载到本地。"
  ),
  bulletItem("课程设计文件：点击左侧目录中的「计划」标题，右侧显示「课程设计文件」的「下载」「预览」（以及「上传」）。"),
  bulletItem(
    "课程实施文件（全部课时）：点击左侧目录中的「实施」标题，右侧显示「课程实施文件」的「下载」「预览」，" +
      "生成的文档包含基本信息和每个课时的实施记录（每个课时从新的一页开始），文件名形如「{课程名称}-课程实施记录.docx」。"
  ),
  bulletItem("课程实施文件（单个课时）：点击「实施」下的「课时 N」，可下载、预览或上传该课时的实施记录。"),
  ...screenshot("execution-all-doc", "点击「实施」标题后显示的「课程实施文件」-- 一次下载或预览全部课时的实施记录"),
  h2("支撑材料"),
  bulletItem(
    "选中单个文件可直接下载；若勾选内容中包含文件夹，系统会自动打包为压缩包" +
      "（文件名形如「课时{课时号}-支撑材料.zip」）后下载。"
  ),
  h2("空白模板"),
  p(
    "在「我的乡土课程」页面可下载/预览当前启用的「乡土课程设计方案模版」「乡土课程实施记录模版」空白文件，" +
      "用于离线填写。该文件同样是根据模板结构实时生成，字体、编号、主题样式与真实模板保持一致，" +
      "且填写提示不会再带有多余的「-」符号前缀。"
  )
);

// ============================================================
// 7. 编辑
// ============================================================
push(
  h1("七、编辑"),
  p(
    "课程设计的所有在线填写内容对教师本人始终保持可编辑状态，不存在需要切换的「编辑模式」，也不会因为已提交而被锁定" +
      "（停用状态除外）。"
  ),
  bulletItem(
    "只有课程设计的所有者（创建该课程设计的教师）可以编辑内容，管理员没有编辑课程内容的权限" +
      "（管理员只能停用/删除/标记优秀案例/撰写点评）。"
  ),
  bulletItem("若课程设计已被管理员停用，页面会提示「该课程设计已被管理员停用，如需修改请联系管理员」，此时无法编辑。"),
  bulletItem(
    "「基本信息」中的标题、年份、学季、乡土主题、年级、学生人数、执教人、预计课时等字段可直接在页面上编辑，" +
      "与其他板块的修改一样，通过页面顶部的「保存草稿」统一保存。"
  ),
  bulletItem(
    "「基本信息」中的「开始日期」由年份和学季决定，不能修改：春季学期为当年 3 月 1 日，秋季学期为当年 9 月 1 日。"
  ),
  bulletItem(
    "「结束日期」默认春季学期为当年 7 月 1 日、秋季学期为次年 1 月 1 日，只能推迟、不能提前，最多推迟一个月" +
      "（春季：7 月 1 日至 8 月 1 日；秋季：次年 1 月 1 日至 2 月 1 日），输入框旁会显示默认日期和最晚日期。" +
      "更改年份或学季后，若已调整的结束日期超出新的范围，会自动恢复为新学期的默认日期。"
  ),
  ...screenshot("plan-basic-info", "「基本信息」中的开始日期与结束日期"),
  note("部分字段的输入框中会显示模板自带的填写提示文字；开始输入后提示文字会被替换，不影响已保存内容。")
);

// ============================================================
// 8. 专家评审
// ============================================================
push(
  h1("八、专家评审"),
  p(
    "专家（或管理员）可以针对课程设计的各个部分——WHY/WHAT/HOW 各板块、每个课时的分课时设计、每个课时的实施记录，" +
      "以及「计划整体点评」「实施整体点评」两个整体入口——分别撰写点评。"
  ),
  bulletItem("点评表单包含评分（0–100，步长 0.5，可不填）与点评内容文本框，点击「提交点评」保存。"),
  bulletItem(
    '由专家账号提交的点评标记为「专家点评」；由管理员账号提交的点评标记为「管理员点评」——' +
      "二者在界面上以不同标签区分，即使同一人同时拥有专家与管理员角色，系统也会按「专家」身份记录。"
  ),
  bulletItem("课程设计「基本信息」页面会显示「专家已点评」标签（一旦存在任意一条专家点评即会显示）。"),
  bulletItem(
    "点评作者本人可以删除自己撰写的点评；但如果该课程设计的相关内容在点评之后被教师修改过，" +
      "该点评会被锁定为历史记录，任何人（含作者与管理员）都无法再删除，以保留完整的评审轨迹。"
  ),
  note("如果某条点评所对应的内容在点评完成后又被教师编辑，该点评行会显示「内容已更新」标签，提示这是一条可能已过时的点评。"),
  ...screenshot("review-panel", "「计划整体点评」板块 -- 专家点评、AI点评、请AI点评与讨论入口")
);

// ============================================================
// 9. AI 评审
// ============================================================
push(
  h1("九、AI 评审（AI 点评）"),
  p(
    '在「计划整体点评」（设计范围）或「实施整体点评」（设计+全部课时实施内容的综合范围）板块，' +
      "课程设计的所有者可以点击「请AI点评」按钮，由系统调用 AI 模型自动生成一份点评（课程提交后，专家和管理员也可以为其请求 AI 点评）。"
  ),
  bulletItem("生成过程中按钮会显示「AI点评生成中...」并保持不可点击状态；即使切换到其他页面再切回来，仍会正确显示生成状态。"),
  bulletItem(
    "AI 会结合该课程设计的具体主题、年级、学校地区给出建议，并在需要时自动检索学习资源库中的相关共享材料作为参考" +
      "（回复下方会显示「参考资料：...」引用列表）。"
  ),
  bulletItem("AI 每次生成点评时都会参考该课程设计此前的全部点评历史，避免给出与已有点评脱节或重复的建议。"),
  bulletItem("生成结果会以「AI点评」标签显示（鼠标悬停可查看具体模型名称），与专家点评、管理员点评分列展示。"),
  bulletItem(
    "AI 点评以浅蓝紫色底色显示：上面一行是类型、模块、点评人、时间等信息，下面整行宽度显示点评全文，便于阅读；" +
      "较长的 AI 点评默认只显示前几行，点击「展开全文」查看全部，点击「收起」恢复。"
  ),
  bulletItem(
    "「计划整体点评」中的 AI 点评附有「AI 设计分数」（如「62 / 100」）：AI 在生成这条点评时，依据当前 AI 设计点评标准对「计划」部分的同一版本内容给出的总分。" +
      "总分显示在这条 AI 点评的「评分」一栏（作者本人查看时，「评分」一栏只显示 AI 设计分数）。" +
      "点击分数，下方的全文区域会改为以表格列出每个维度的得分与等级、AI 给出的评分理由，以及评分标准中该维度的考察要点，最后是总评；" +
      "再次点击分数，或点击「内容」一栏的「查看点评」，即回到点评全文。两者共用「展开全文」/「收起」。"
  ),
  bulletItem(
    "分数与点评针对的是同一版本的内容：如果之后课程内容又有修改，这条 AI 点评会出现橙色的「内容已更新」标记，表示点评和分数都针对修改前的内容，" +
      "可再次「请AI点评」获得新的点评和分数。"
  ),
  bulletItem(
    "「实施整体点评」中的 AI 点评附有「AI 实施分数」：AI 依据 AI 实施点评标准（来自学习资源库「实施质量评价指标体系」，" +
      "包括有温度、有深度、有广度、有效度四个维度），对照各课时的实施记录与支撑材料给出的总分，查看方式与 AI 设计分数相同。" +
      "此外，附加维度「教师反思质量」单独计分，满分 5 分，不计入 100 分：示范 3–5 分，合格 1–2.5 分，萌芽 0 分（方向错位或未见教师反思即为萌芽）。" +
      "分数显示为「总分 / 100 + 附加分 / 5」（如「82 / 100 + 3 / 5」），附加分的等级与理由列在各维度打分理由的下方。"
  ),
  bulletItem(
    "AI 设计分数怎么算：评分要点标有分值的维度，AI 会逐项打分并各附一句理由，维度得分就是各评分要点得分之和；" +
      "评分要点未标分值的维度，AI 直接给出维度得分。每一项都按证据的充分程度在 0 到满分之间取值（以 0.5 分为单位）：" +
      "达到示范水平且证据具体充分约得 85%–100%，合格约 60%–84%，萌芽或证据零星约 20%–59%，完全没有相关证据得 0 分；只有示范描述的每一点都有具体证据时才给满分。" +
      "等级（优秀/良好/合格/待改进）按维度得分所在的分数区间确定。未得满分的评分要点，理由中会以「不足：」写明扣分原因，可据此改进。"
  ),
  bulletItem(
    "AI 实施分数怎么算：AI 逐个课时查找每个评分要点的实施证据（实施记录与支撑材料中具体发生的事），并摘录该课时的原文作为依据；系统核对摘录确实出自该课时后，按有证据的课时数计分。" +
      "贯穿全程的要点（如情感安全、合作、学生主体性）按有证据课时的占比计：≥60% 的课时有证据为示范，30%–59% 为合格，只有概括描述（如「学生积极参与」）的课时按半个计；" +
      "驱动问题、学科融合、五育有一处具体证据即达示范；持续探究看有实施内容的课时数和迭代调整；学习空间看实地参观、走访等真实场域学习，以及家长、手艺人、讲解员等进课堂的次数；" +
      "学生认知与 SEL 成长要求多个课时、前后半程都有具体证据。每个评分要点的理由会写明哪些课时有证据（附摘录）、哪些课时没有，未得满分的写明「不足：」。" +
      "因此，每个课时都如实记录课堂上具体发生的事，比在少数课时写得很长更能体现实施质量。"
  ),
  bulletItem("至少有一个课时填写了实施记录或上传了支撑材料后，才能在「实施整体点评」中请 AI 点评；之后修改实施记录，同样会出现「内容已更新」标记。"),
  bulletItem(
    "AI 实施点评标准的原文就在学习资源库「2026」分类的「实施质量评价指标体系」主题中（具体评分版、完整说明版两份 Word 文档），" +
      "可随时查看或下载，在填写实施记录、请 AI 点评之前对照自查。"
  ),
  bulletItem(
    "写好实施记录中的反思部分，有助于提高「教师反思质量」附加分：反思应对照至少两个倡导方向（如社会情感学习、项目式探究、目标达成、学科/五育融合、学生主体性），" +
      "结合课堂上的具体事件分析原因，并写出下一步的调整方向；只描述流程、或只谈纪律管理与成果美观，会被评为萌芽。"
  ),
  bulletItem(
    "评分只认实施记录和支撑材料中的内容：课程设计中写好的计划不算已实施的证据，没有记录的环节按无证据处理。" +
      "实施记录中与设计方案高度重合的文字（照抄的教学过程、活动安排）会被系统识别为计划，不计为证据，请写这节课实际怎么上的、学生做了什么。" +
      "教师对课堂中具体事件的描述即可作为证据，评分标准没有要求的地方不会因缺少学生原话而扣分；记录学生的原话、个案和作品仍是很好的做法。"
  ),
  bulletItem("AI 能读取在线实施记录和 Word、PPT、PDF 文件中的文字。上传为图片的学习单、学生作文等手写材料和课堂照片，会由 AI 分批识读（不是上传后立即识读）：手写内容按学生本人所写计为证据，课堂照片的画面可证明活动确已开展；课件截图和实物照片不计为实施证据。打分说明和点评中引用了图片里的内容时，会注明是第几课时的哪张图片（如「第 3 课时图片【学习单1.jpg】（学习单）」），便于核对。尚未识读的图片、Word 文件中嵌入的照片以及扫描版 PDF，AI 仍看不到内容，只计为「含 N 张图片」。课堂过程、学生发言和反思等重要内容，最好写在在线实施记录或文件的文字中。"),
  bulletItem("AI 设计分数和 AI 实施分数仅作者本人、专家和管理员可见，其他教师浏览您的课程设计时看不到。"),
  ...screenshot("ai-design-score-row", "点击「评分」一栏的 AI 设计分数后显示的各维度得分"),
  ...screenshot("ai-execution-score-row", "「实施整体点评」中的 AI 点评及其 AI 实施分数"),
  bulletItem("「基本信息」页面会显示「AI已设计点评」「AI已实施点评」标签，分别表示「计划整体点评」「实施整体点评」中已有 AI 点评。"),
  warn("其他教师无法为您的课程设计请求 AI 点评；专家和管理员只能在课程提交后请求。")
);

// ============================================================
// 10. 评审轨迹/历史
// ============================================================
push(
  h1("十、评审轨迹与历史"),
  p(
    "每个点评板块内的点评列表均按「时间倒序」展示该部分收到的全部点评（AI点评/专家点评/管理员点评），" +
      "包含评分、点评内容（较长内容可点击「展开」/「收起」，AI 点评为「展开全文」/「收起」）、点评人、点评时间等信息，构成该部分的完整评审轨迹。"
  ),
  bulletItem(
    "「计划整体点评」「实施整体点评」这两个整体入口还会额外显示「模块」一列，标明每条点评具体对应哪个板块/课时，" +
      "点击可直接跳转到对应内容。"
  ),
  bulletItem(
    '若某条点评对应的内容后来被编辑过，会显示「内容已更新」标签，提示这条历史点评可能已不完全反映当前内容——' +
      "这正是系统用来标记评审轨迹「新旧」关系的方式，而不是把点评按内容版本分组折叠。"
  ),
  note("系统没有单独的「评审历史」页面，所有评审轨迹都直接展示在课程设计详情页对应板块内，无需另外查找。")
);

// ============================================================
// 11. AI 讨论
// ============================================================
push(
  h1("十一、AI 讨论"),
  p(
    "针对某一条 AI 点评（不包括专家点评/管理员点评），课程设计所有者可以点击该条点评右侧的「讨论」链接" +
      "（鼠标悬停提示：「打开欣欣小助手，就这条点评继续提问」），系统会打开「欣欣小助手」聊天面板，" +
      "并自动加载该条点评的具体内容作为上下文，教师可以直接针对这条点评继续追问。"
  ),
  bulletItem("该讨论是一段独立的对话线程，与该课程设计的一般性对话线程互不干扰，可通过「欣欣小助手」的「历史」列表分别查看。"),
  warn(
    "如果课程设计在这条 AI 点评生成之后又被编辑过，欣欣小助手会在回答时主动提醒：" +
      "「该点评基于该课程设计的旧版本，课程内容可能已发生变化」，请留意这一提示，必要时重新请求一次 AI 点评。"
  ),
  note("「讨论」链接仅对课程设计所有者本人可见，其他教师、专家、管理员查看同一条 AI 点评时不会看到此按钮。")
);

// ============================================================
// 12. AI 聊天助手「欣欣小助手」
// ============================================================
push(
  h1("十二、AI 聊天助手「欣欣小助手」"),
  p(
    "「欣欣小助手」是一个悬浮在页面右下角的智能助手面板，既可以回答问题，也可以按您的要求代办系统操作（见下文「代办操作」），" +
      "任意页面、任意登录用户均可使用，" +
      "点击右下角带「Ai」字样图标的绿色圆形按钮即可展开面板（展开后按钮变为「×」，再次点击即可收起），面板大小可通过左上角的拖拽手柄调整。"
  ),
  h2("使用范围与上下文"),
  bulletItem(
    '浏览某个课程设计详情页（网址形如 "/plans/数字"）时打开欣欣小助手，对话会自动关联到该课程设计，' +
      "教师可以直接询问与这份课程设计相关的问题。" +
      "例外：如果这份课程设计是欣欣小助手刚在另一段对话中为您新建或修改的，打开它时会接着那段对话继续（见下文「代办操作」）。"
  ),
  bulletItem("通过某条 AI 点评的「讨论」链接打开时，对话会关联到该条具体点评（见上一章）。"),
  bulletItem("不在上述任何场景下打开时，则是一条通用对话，不关联具体课程设计。"),
  bulletItem(
    "回复中提到系统里已有的课程设计时（例如「列出我的课程设计」），标题会显示为链接，点击即可在当前窗口打开该课程设计，欣欣小助手面板和对话保持不变；" +
      "提到「学习资源库」「回收站」等页面时也会附上链接（只链接您有权访问的页面）。按住 Ctrl（Mac 为 ⌘）点击可在新标签页中打开。" +
      "导出的 Word、PDF 或 Markdown 文档中，这些链接同样可以点击。"
  ),
  ...screenshot("copilot-links", "回复中的课程设计标题均为链接，点击即可打开"),
  bulletItem("欣欣小助手可以在需要时自动检索学习资源库中的共享材料作为参考依据，回复下方会显示引用来源。"),
  bulletItem(
    "需要照片时（如「能显示黄陂三鲜的照片吗？」），欣欣小助手会把照片直接显示在回复下方：优先使用学习资源库中已上传的图片（标注「已审核」）；" +
      "资源库中没有时，会从联网检索到的网页中挑选与主题相符的照片（由 AI 判断是否切题，并剔除海报、广告和以人物为主的图片），" +
      "每张注明来源网站并标注「网络图片，未经审核」，点击来源可打开原网页，点击照片可查看大图。网络图片版权归原网站，用于教学材料前请核实来源与授权。" +
      "导出对话时，Word 和 PDF 中也会包含这些照片及其来源。"
  ),
  ...screenshot("copilot-photos", "回复下方显示的照片（注明来源）"),
  bulletItem(
    "学习资源库中没有相关内容（或您明确要求上网查找）时，欣欣小助手会联网检索公开信息，并在回复中说明信息来自网络；" +
      "回复下方会以「网络来源」列出所引用的网页，点击可在新标签页中打开。网络内容未经审核，请自行核实后再使用。"
  ),
  h2("按您的角色与情况定制"),
  p(
    "欣欣小助手会根据登录账号的角色（教师、专家、管理员）和您在系统中的情况来回答和提供帮助，" +
      "例如向教师介绍起草和完善课程设计，向专家介绍审阅和点评，不会推荐您的角色用不到的功能。"
  ),
  bulletItem(
    "打开一段新对话时，面板中会列出几条推荐提问，点击即可直接发送。推荐内容随角色和情况而变：" +
      "教师有尚未提交的草稿时，第一条通常是「继续完善《课程标题》」（您最近编辑的草稿），参见本章末尾「面板操作」的截图。"
  ),
  bulletItem(
    "助手了解您的姓名、学校，以及您本人课程设计的数量与状态（草稿、已提交待点评、已点评）和最近编辑的几份课程设计，" +
      "因此可以直接问「我的课程设计还有哪些没提交？」，无需先说明自己是谁、在哪所学校。"
  ),
  h2("记忆"),
  p(
    "希望助手长期记住的信息（如任教年级与学科、学生特点、偏好的回复方式），可以直接告诉它「请记住：……」。" +
      "助手会把它保存为一条「记忆」，回复下方显示「已记住：……」；之后的所有对话（包括新对话）都会参考这些信息，无需每次重复。"
  ),
  bulletItem(
    "不必每次都说「请记住」：您在对话中提到的长期信息（例如「我们学校没有厨房，但有一块菜地」「以后回复详细一点」），助手也可能在回复时直接记下；" +
      "此外，每段对话结束约 10 分钟后，系统会再由 AI 回顾一遍，把其中值得长期记住的信息补记下来，这类记忆在「记忆」中标注「自动」。" +
      "自动记忆只依据您本人说的话，不会记录学生姓名、联系方式等个人信息，也不会修改您亲手添加或修改过的记忆。"
  ),
  bulletItem(
    "点击面板顶部的「记忆」可查看全部记忆，并可「修改」「删除」或「+ 添加记忆」；也可以在对话中说「忘掉……」，助手会删除对应的记忆。" +
      "不希望自动记忆时，取消勾选「记忆」页顶部的「允许欣欣小助手自动记住对话中的重要信息」即可（在对话中明确说「请记住」仍然有效）。"
  ),
  bulletItem("记忆之间有出入时（例如先记了「任教五年级」，后来又记了「同时任教五、六年级」），助手以较新的一条为准；也可以直接删除过时的那条。"),
  bulletItem("记忆只有您本人可见，每条不超过 300 字，最多 50 条。请不要在记忆中保存学生姓名、联系方式等个人信息。"),
  ...screenshot("copilot-memory", "面板顶部「记忆」：自动记忆开关，以及查看、修改、删除或添加记忆"),
  h2("针对某一栏提问（小助手按钮）"),
  p(
    "在课程设计详情页填写或查看基本信息、WHY/WHAT/HOW、分课时设计或实施记录时，把鼠标移到某一栏（或某个小标题、页面标题）上，" +
      "或在这一栏中输入时，它的名称旁会出现带「Ai」标志的「小助手」按钮；鼠标移到按钮上会弹出提问菜单。" +
      "选择其中一项，欣欣小助手会自动打开并就这一栏作答——无需再描述是哪一部分，也无需把内容复制过去。"
  ),
  ...screenshot("copilot-ask-menu", "鼠标移到某一栏上出现的「小助手」菜单"),
  bulletItem(
    "菜单内容随您与这份课程设计的关系而不同：作者本人可选「帮我完善」「这里该怎么写」「找思路和资料」「检查前后一致」；" +
      "专家或管理员查看他人的课程设计时可选「解读这里」；其他教师浏览时可选「解读这里」「有什么可借鉴」。任何时候都可以选「自由提问…」，自己输入问题。"
  ),
  bulletItem(
    "「基本信息」部分的菜单专为确定课程方向而设：作者可选「推荐标题」「推荐乡土主题」「检查信息匹配」" +
      "（标题一栏旁为「推荐标题」「检查信息匹配」，乡土主题一栏旁为「推荐乡土主题」「推荐标题」）。" +
      "欣欣小助手会结合您学校所在地的乡土资源和已填写的内容互相推断：已知学校可推荐乡土主题和标题，已知标题可推荐对应的乡土主题，已知乡土主题可推荐结合当地的标题；" +
      "推荐的乡土主题一定取自系统的乡土主题选项。"
  ),
  ...screenshot("copilot-basic-info-menu", "基本信息中「乡土主题」一栏旁的「小助手」菜单"),
  bulletItem(
    "欣欣小助手会读取这一栏当前的内容，以及模板对这一栏的填写提示；" +
      "在小标题或页面标题处提问时，读取的是这一部分的全部栏目。"
  ),
  bulletItem(
    "如果作者在页面上有尚未点击「保存草稿」的修改，选择菜单项时系统会先自动保存（与「保存草稿」相同，不会改变提交状态），" +
      "之后在面板里每次发送问题前也会自动保存，确保欣欣小助手看到的课程设计与页面显示一致（例如页面上把预计课时改为 10 后提问，助手看到的也是 10）。" +
      "若自动保存失败（例如某项基本信息填写不合规），页面顶部会提示原因，本次提问不会发出，请修改后重试。"
  ),
  bulletItem(
    "面板输入框上方会显示「针对：……」标签，之后在面板里继续追问，仍然针对这一栏（每次发送都会读取它的最新内容）；" +
      "点击标签右侧的「×」即可改为普通提问。发出的消息上方也会标注它针对的是哪一栏，导出对话时同样保留。"
  ),
  bulletItem(
    "欣欣小助手给出的修改稿不会自动写入课程设计。作者如需直接替换，可明确告诉它「写进去」，它会按「代办操作」的方式办理；" +
      "也可以自行复制修改稿后粘贴到这一栏。"
  ),
  ...screenshot("copilot-focus", "针对「认知思维目标」一栏的对话：输入框上方的「针对」标签与助手给出的修改稿"),
  h2("代办操作"),
  p(
    "除了回答问题，欣欣小助手还可以按您的要求直接在系统中办理操作，省去手动填写和点击。" +
      "助手的权限与您本人完全相同：您本人在系统中能做的，才能请助手代办；您做不了的，助手也做不了。"
  ),
  bulletItem(
    "例如，与助手讨论出一份课程设计草案后，直接说「把这个草案建成一个新的课程设计」，" +
      "助手会按当前模板把草案内容逐项填入对应栏目（含分课时设计），新建一份草稿。"
  ),
  bulletItem(
    "也可以请助手「修改基本信息里的年级和课时数」「把第二课时的实施记录填上……」「请 AI 点评这份课程设计」" +
      "「列出我还没提交的课程设计」「把讨论内容整理成 Word 文档」等。"
  ),
  bulletItem(
    "新建或修改您本人的草稿内容会直接完成，「我的乡土课程」列表会自动刷新显示新建的课程设计，回复下方还会出现「打开《课程标题》」链接。" +
      "之后无论通过该链接还是从「我的乡土课程」列表打开这份课程设计，欣欣小助手都会接着当前这段对话继续，不会另起一段新对话（如需全新对话，可点击「新对话」）。" +
      "如果您正在浏览该课程设计，页面会自动刷新显示助手修改后的内容；" +
      "若页面上有您尚未保存的修改，则不会自动刷新，而是提示您——此时保存会覆盖助手的修改。"
  ),
  bulletItem(
    "提交待点评、删除，以及其他会被他人看到或无法撤销的操作，助手不会直接执行，" +
      "而是在回复下方生成一张「待确认」卡片，写明将要执行的具体操作；" +
      "您核对无误后点击「确认执行」才会真正执行，点击「取消」则不执行。卡片随后会显示「已执行」「已取消」或「执行失败」及原因。"
  ),
  bulletItem(
    "请助手「草拟一份……课程设计」（例如「以黄陂三鲜为标题，为五年级草拟一个为期5周的乡土课程设计」）时，" +
      "助手会先检索学习资源库和网络资料、拟定大纲，再同时撰写各部分，按系统课程设计模板生成完整草案（学习目标、项目简介、入项/探究/制作与迭代/出项及每个课时的详细设计），通常约需 1 分钟，期间进度卡片会显示各步骤。" +
      "起草时会结合您所在学校的地区特点（主题并非本地特产时，会设计与本地生活的联系或对比），并参考本对话中您此前提到的背景与要求（如学生情况、需要避免的活动），在草案开头列出「已参考您在对话中提到的背景与要求」，便于核对是否有遗漏。"
  ),
  bulletItem(
    "草案下方有「新建为课程设计」按钮，点击即可把草案一次性保存为新的课程设计草稿（各栏目自动填好），随后按钮变为「打开《课程标题》」链接。" +
      "也可以先在对话中要求修改（如「把第3课时改成实地参观」），满意后再保存。"
  ),
  ...screenshot("copilot-draft", "助手起草的课程设计草案及「新建为课程设计」按钮"),
  note("助手代为新建或填写的内容，建议到课程设计页面核对一遍后再提交待点评。"),
  ...screenshot("copilot-action-confirm", "欣欣小助手生成的「待确认」操作卡片"),
  h2("耗时较长的请求"),
  p(
    "大多数问题几秒内即可得到回复。草拟课程设计、联网检索等耗时较长的请求，如果几秒内未完成，" +
      "问题下方会出现一张「正在处理」卡片，逐项显示助手的进度（如「检索学习资源库」「联网检索」「整理并撰写回复」）及已用时间。"
  ),
  bulletItem("处理期间可以继续提问，其他问题会照常回复；耗时请求完成后，回复会出现在原问题的正下方，面板会自动滚动到该回复。"),
  bulletItem("点击卡片上的「取消」可放弃该请求（正在进行的步骤结束后停止），对话中会留下「（已取消该请求）」记录，助手之后不会再回答它。"),
  bulletItem("关闭面板不影响处理；重新打开面板时，进度卡片会恢复显示。"),
  bulletItem(
    "如果处理失败，或因系统更新而中断，卡片会显示原因，并提供「重试」（重新处理该请求）和「忽略」（不再处理）两个按钮。"
  ),
  ...screenshot("copilot-task", "耗时较长的请求：「正在处理」进度卡片"),
  h2("上传附件"),
  p("可以把文件或图片交给欣欣小助手阅读，再就其内容提问或请它代办操作，无需先把内容复制成文字。添加附件有三种方式："),
  bulletItem("点击输入框左侧的回形针按钮，从电脑中选择文件（可一次选择多个）。"),
  bulletItem("把截图直接粘贴到输入框中（例如用截图工具截图后按 Ctrl+V / ⌘+V）。"),
  bulletItem("把文件从电脑中直接拖到欣欣小助手面板上。"),
  p(
    "支持的格式：Word（.docx）、PowerPoint（.pptx）、PDF、Excel（.xlsx）、文本（.txt / .md / .csv）以及常见图片格式；" +
      "单个文件不超过 20MB，每条消息最多 5 个附件。"
  ),
  bulletItem(
    "附件会先显示在输入框上方，系统随即读取其中的文字（图片则由 AI 识别其中的文字和内容），完成前显示「上传」「解析中...」或「识别中...」，此时暂不能发送。" +
      "点击附件右侧的「×」可在发送前移除。"
  ),
  bulletItem("可以只发送附件而不输入文字，助手会先概括附件内容，再询问您需要如何处理；也可以同时写明要求，例如「把这份教案建成一个新的课程设计」。"),
  bulletItem(
    "旧版 Office 格式（.doc / .ppt / .xls）无法读取，请先在 Office 或 WPS 中另存为 .docx / .pptx / .xlsx 再上传；" +
      "扫描版 PDF 中没有可提取的文字，附件上会显示警告图标，助手将无法阅读其内容。"
  ),
  note("篇幅很长的文件，助手每次只会读取前面的一部分，并会在回答中说明。附件随所在对话一起保存，删除对话时一并删除。"),
  ...screenshot("copilot-attachments", "已添加附件（一个 Word 文件和一张粘贴的截图）、准备发送的欣欣小助手面板"),
  h2("导出对话"),
  p("可以把与欣欣小助手的对话导出为文档，便于保存、打印或分享。点击面板顶部的「导出」后："),
  bulletItem("选择「整段对话」导出当前对话的全部内容（包括面板中没有显示的较早消息），或选择「选择部分消息」后勾选需要的消息（点击消息即可勾选或取消，可用「全选」「清空」）。"),
  bulletItem(
    "点击「Word」或「Markdown」下载对应格式的文件；点击「PDF」会打开浏览器的打印对话框，在其中选择「另存为 PDF」即可保存。" +
      "导出内容包含每条消息的发送时间、表格与列表等格式、附件名称（Word 和 PDF 中还会显示上传的图片）、操作卡片的执行状态以及参考资料来源。"
  ),
  bulletItem("点击「取消」或再次点击「导出」可退出导出状态。"),
  bulletItem(
    "也可以直接在对话中提出要求，例如「请用对话内容产生 Word 文档」（原样导出到目前为止的对话），" +
      "或「把上面的讨论整理成一份教学活动方案，生成 Word 文档」（由助手撰写一份正式文档）。" +
      "助手回复下方会出现文档卡片，点击「下载」即可获取文件（PDF 则点击「打印 / 另存为 PDF」）。"
  ),
  ...screenshot("copilot-export", "导出对话：选择部分消息"),
  h2("面板操作"),
  table(
    ["按钮/区域", "作用"],
    [
      [
        "历史",
        "查看此前的历史对话列表（按最近活动时间排序），可点击进入某条历史对话继续查看，" +
          "也可删除不再需要的历史对话（删除前会二次确认，且无法撤销）。",
      ],
      ["新对话", "结束当前浏览的历史对话、开始一条全新的对话。"],
      ["记忆", "查看、修改、删除或添加欣欣小助手跨对话记住的关于您的信息，开启或关闭自动记忆（见上文「记忆」）；再次点击「返回」回到对话。"],
      ["推荐提问", "新对话中按您的角色与情况列出的提问，点击即可发送（见上文「按您的角色与情况定制」）。"],
      ["导出", "将当前对话的全部或部分消息导出为 Word、Markdown 或 PDF（见上文「导出对话」）。"],
      ["返回当前对话", "查看某条历史对话时出现的链接，点击可返回当前页面对应的最新对话。"],
      ["回形针按钮", "选择文件作为附件；也可直接在输入框中粘贴截图，或把文件拖到面板上（见上文「上传附件」）。"],
      ["输入框 + 发送按钮", "输入问题后按 Enter 键或点击输入框右侧的圆形向上箭头按钮发送；需要换行时按 Shift+Enter（使用拼音等输入法选字时按 Enter 不会发送）。输入框会随内容自动增高。发送过程中按钮会显示转圈图标并暂时禁用，助手回复前会显示「思考中...」。附件尚在解析时暂不能发送。"],
      ["确认执行 / 取消", "出现在「待确认」操作卡片上，用于执行或放弃助手提出的操作（见上文「代办操作」）。"],
      ["取消 / 重试 / 忽略", "出现在「正在处理」进度卡片上：取消正在处理的请求；处理失败或中断时重新处理或不再处理（见上文「耗时较长的请求」）。"],
      ["新建为课程设计", "出现在助手起草的课程设计草案下方，点击即把草案保存为新的课程设计草稿（见上文「代办操作」）。"],
      ["打开《课程标题》", "助手新建或修改课程设计后出现的链接，点击直接打开该课程设计，对话保持不变。"],
    ],
    [1, 2]
  ),
  spacer(),
  note("离开当前页面（切换到其他课程设计或其他功能页）不会清空对话内容，只会在再次打开时按新的上下文加载「当前」对话。"),
  ...screenshot("copilot-panel", "「欣欣小助手」面板（新对话，含按角色与情况推荐的提问）")
);

// ============================================================
// 13. 执行阶段支撑材料管理
// ============================================================
push(
  h1("十三、执行阶段支撑材料管理"),
  p(
    '每个课时的「实施」板块下都有一个「支撑材料」子页面（页面标题会显示为「支撑材料 · 课时 N」），' +
      "提供功能较完整的文件管理器，供教师存放该课时实施过程中产生的课件、图片、视频等辅助材料。"
  ),
  h2("主要功能"),
  table(
    ["功能", "说明"],
    [
      ["上传", "点击「上传」按钮多选文件，或将文件/文件夹直接拖拽到面板中（拖拽文件夹会保留原有目录结构；拖到面板以外的位置不会上传）。上传时显示进度条和预计剩余时间，上传期间不会因超时退出登录（见「3. 支撑材料上传」）。"],
      ["上传文件夹", "点击「上传文件夹」选择一个文件夹，连同其中的子文件夹与文件整体上传，保留原有目录结构。"],
      ["新建文件夹", "点击「新建文件夹」创建子文件夹，支持任意层级嵌套。"],
      ["预览", "选中单个文件时可用，在新标签页中查看内容。"],
      ["下载", "支持多选下载；若选中内容包含文件夹，会自动打包为压缩包下载。"],
      ["重命名", "仅支持对单个文件夹重命名。"],
      ["移动到...", "通过文件夹选择弹窗，将选中的文件/文件夹移动到目标位置。"],
      ["删除", "支持批量删除；若选中内容包含文件夹，会连同文件夹内全部内容一并删除，删除前会二次确认，且无法撤销。"],
    ],
    [1, 3]
  ),
  spacer(),
  bulletItem("列表/图标两种查看方式可自由切换；支持表头「全选」多选操作。"),
  bulletItem("文件图标与分类会依据扩展名自动识别（视频/图片/课件PPT等），仅影响展示，不影响实际存放位置。"),
  bulletItem(
    "课程设计所有者拥有全部操作权限；管理员即使不是所有者，也可以下载支撑材料，但不能上传/移动/删除/重命名" +
      "（这些操作仅限所有者本人）。"
  ),
  ...screenshot("lesson-file-manager", "「支撑材料」文件管理器"),
  h2("总结"),
  p(
    "课程设计详情页左侧目录中「计划」「实施」之下还有一个「总结」入口，是整门课程共用的网盘式文件空间，" +
      "用于存放不属于某一个课时、而是面向整门课程的总结材料，例如总结报告、成果展示、照片、视频等。"
  ),
  bulletItem("使用方式与上面的「支撑材料」文件管理器完全相同：上传、上传文件夹、拖拽整个文件夹、新建文件夹、预览、下载、移动、重命名、删除。"),
  bulletItem("「总结」中的文件不计入「实施完成度」（实施完成度只统计各课时的实施记录与支撑材料）。"),
  bulletItem("权限与「支撑材料」相同：所有者可全部操作，其他可查看本课程设计的用户只能查看和下载。"),
  ...screenshot("plan-summary", "「总结」文件空间")
);

// ============================================================
// 14. 模板迁移
// ============================================================
push(
  h1("十四、模板迁移"),
  p(
    "当管理员发布了新版本的「乡土课程设计方案」模板，并针对旧版本发起迁移后，仍使用旧版本模板的教师会在系统中看到" +
      "醒目的迁移提示，需要教师主动确认迁移，系统不会自动、静默地修改已有课程设计内容。"
  ),
  h2("什么时候会看到迁移提示"),
  bulletItem("「我的乡土课程」页面顶部会出现闪烁的橙色「迁移课程计划（N）」按钮，N 为受影响的课程设计数量。"),
  bulletItem("受影响的每份课程设计卡片上会出现闪烁的「待迁移」标签。"),
  ...screenshot("plans-list", "闪烁的「迁移课程计划」按钮与课程设计卡片上的「待迁移」标签"),
  h2("点击迁移后会发生什么"),
  numberedItem("系统会将该教师名下全部标记为「待迁移」的课程设计，逐一从旧模板结构迁移到当前启用的新模板结构。", 1),
  numberedItem(
    '迁移采用「字段标签文字匹配」的方式：优先精确匹配字段名称，其次按同一分组匹配，' +
      "再按最长公共前缀匹配（例如旧字段「公开展示方式」可以匹配到新字段「公开展示方式（真实受众）」）。",
    2
  ),
  numberedItem("原字段中为空、或者只包含填写提示文字、或者是系统占位符「（未填写）」的内容，不会被当作有效内容迁移。", 3),
  numberedItem("迁移完成后，系统会提示「已迁移 N 个乡土课程设计，其中 M 个有内容需手动整理。」", 4),
  h2("「手动迁移内容」板块"),
  p(
    "如果旧模板中的某些已填写内容在新模板里找不到对应字段，系统不会丢弃这些内容，而是将其完整保留，" +
      "并在课程设计详情页侧边栏新增一个闪烁的「手动迁移内容」入口，页面提示："
  ),
  italicLine(
    "「以下内容来自旧版模板，新版模板中没有对应字段，请手动将需要保留的内容复制到相应板块后删除本板块。" +
      "本板块不会包含在下载的文档中。」"
  ),
  bulletItem("教师需要自行判断这部分内容是否还有保留价值，如有价值请手动复制粘贴到新模板对应的字段中。"),
  warn(
    '确认没有需要保留的内容后，点击「删除本板块」按钮清除该提示区域（确认框："确定删除手动迁移板块吗？' +
      '此操作无法撤销。"），课程设计卡片上的「待手动整理」标签也会随之消失。'
  ),
  note(
    "「待迁移」与「待手动整理」是两个先后出现、不会同时存在的标签：点击迁移会立即清除「待迁移」，" +
      "只有当迁移后确实留有未匹配内容时，才会转为出现「待手动整理」。"
  ),
  ...screenshot("manual-migration-panel", "「手动迁移内容」板块")
);

// ============================================================
// 15. 学习资源库
// ============================================================
push(
  h1("十五、学习资源库"),
  note(
    '系统导航栏中的正式名称是「学习资源库」，供所有人（无需登录）浏览共享学习材料；本手册后续如提到「资料库」，' +
      "均指同一入口。"
  ),
  p("学习资源库由管理员按「分类 → 主题」两级组织和维护，所有人均可浏览与下载（无需登录），教师无法自行新增分类或主题。"),
  h2("每个主题下的四个标签页"),
  table(
    ["标签页", "内容"],
    [
      ["基本信息", "分类、主题、主讲人、备注等信息（管理员维护）。"],
      ["材料内容", "与「支撑材料」相同的文件管理器，用于存放该主题下的 Word 文档、课件、图片、视频等材料，可直接下载。"],
      ["视频链接", "该主题相关的视频链接列表（描述 + 链接地址）。"],
      [
        "知识卡片",
        "由 AI 根据该主题下的全部材料自动生成（也可人工编辑）的内容摘要卡片，包含标题、摘要、要点、标签；材料增删后会自动更新，卡片顶部显示最近更新时间。",
      ],
    ],
    [1, 3]
  ),
  spacer(),
  ...screenshot("materials-library-content", "某主题的「材料内容」标签页 -- 文件列表"),
  p("页面顶部提供「搜索材料库...」搜索框，可按关键字快速定位到相关主题。"),
  note("欣欣小助手与 AI 点评在生成回答时，也会在需要时自动检索学习资源库中的内容作为参考依据。"),
  note("「2026」分类下的「实施质量评价指标体系」主题是 AI 实施点评标准的依据，参见「九、AI 评审」。")
);

// ============================================================
// 16. 教师分享
// ============================================================
push(
  h1("十六、教师分享"),
  p(
    "「教师分享」是教师交流观点与经验的园地：管理员设定话题（如「一堂乡土课程带来的影响」），" +
      "教师围绕话题发布自己的分享，并附上 Word 文档、课件 PPT、图片、视频等文件。全体登录用户均可浏览与下载。"
  ),
  ...screenshot("teacher-share", "「教师分享」页面 -- 上方为筛选栏，左侧为话题目录，右侧为一条分享及其文件"),
  h2("浏览与搜索分享"),
  bulletItem(
    "页面上方的筛选栏可按「话题」「教师姓名」「学校」查找分享（可组合使用，学校以「学校名称」显示，可按学校名称、欣欣学校名称或编号搜索），用法与「全部乡土课程」相同；" +
      "筛选后左侧只显示有匹配分享的话题，括号中显示「匹配数/总数」，点击「清除筛选」恢复全部。"
  ),
  bulletItem("左侧目录列出全部话题，括号中的数字是该话题下的分享数；点击话题左侧的箭头可展开/收起，看到其下的每条分享。"),
  bulletItem("点击话题名称，右侧以卡片形式列出该话题下的所有分享（标题、简介、作者及学校、发布日期、关联课程），点击「查看分享」打开。"),
  bulletItem("打开一条分享后，可看到其话题、作者、发布日期、关联课程（点击课程名可跳转到该课程设计）和简介，下方「分享内容」中可预览、下载文件。"),
  h2("发布分享"),
  bulletItem("在左侧点击话题，再点击右侧话题栏中的「我要分享」。"),
  bulletItem("填写「标题」（必填）、「简介」（可选），并可在「关联课程」中选择您的一门乡土课程（可选）。"),
  bulletItem("点击「发布」后即进入这条分享，在下方「分享内容」中上传文件：与「支撑材料」相同的文件管理器，支持多文件、上传或拖拽整个文件夹、新建文件夹、移动和删除。"),
  h2("修改与删除分享"),
  bulletItem("只有分享的作者本人和管理员可以修改或删除分享，以及上传、删除其中的文件；其他用户只能浏览和下载。"),
  bulletItem("打开分享，点击「编辑」修改标题、简介或关联课程；点击「删除本分享」将永久删除该分享及其全部文件，无法恢复。"),
  bulletItem("管理员也可以代教师上传分享，并指定该教师为作者；这样的分享与您自己发布的一样，您可以修改、删除并管理其中的文件。"),
  h2("话题由管理员维护"),
  p(
    "话题由管理员新建、修改和删除，教师无法自行新增话题。" +
      "一个话题下一旦有了分享，该话题即不能再修改或删除，以免分享内容与话题脱节。"
  )
);

// ============================================================
// 十七、学校管理
// ============================================================
push(
  h1("十七、学校管理"),
  p(
    "系统中的学校名录（学校编号、学校名称、欣欣学校名称）用于教师注册时选择所在学校，以及各页面按学校展示与筛选。" +
      "导航栏中的「学校管理」仅管理员与超级管理员可见，用于维护这份名录；教师无需操作，但可了解学校在系统中的显示方式。"
  ),
  ...screenshot("school-admin", "「学校管理」页面 -- 上方为「添加学校」与「从 Excel 批量导入」，下方为可搜索的学校列表（「删除」仅超级管理员可见）"),
  h2("学校的显示方式"),
  bulletItem("系统各处（注册与个人信息中的学校选择、全部乡土课程、数据看板、教师分享、用户管理等）均以学校的「学校名称」显示学校；没有学校名称的学校显示其欣欣学校名称。"),
  bulletItem("选择或筛选学校时，可按学校名称、欣欣学校名称或学校编号的任意部分搜索。"),
  h2("添加学校"),
  bulletItem("在「添加学校」中填写「学校编号」（正整数，必填）、「学校名称」（必填）和「欣欣学校名称」（可选），点击「添加」。"),
  bulletItem("学校编号不能与已有学校重复；添加后，该学校立即出现在各页面的学校选择列表中。"),
  h2("从 Excel 批量导入"),
  bulletItem("在「从 Excel 批量导入」中选择 .xlsx 或 .csv 文件，点击「导入」。文件第一个工作表需包含「学校编号」和「学校名称」两列（「学校名称」列也可写作「地址」），「欣欣学校名称」列可选；表头可以不在第一行。"),
  bulletItem("文件中已存在的学校编号会更新其学校名称，并在填写了欣欣学校名称时一并更新（留空则保留原欣欣学校名称）；新的学校编号会新增。"),
  bulletItem("缺少学校编号或学校名称、编号不是正整数、或编号在文件中重复的行会被跳过；导入完成后显示新增、更新、未变化的学校数，并列出每个跳过的行号及原因。"),
  bulletItem("导入是整体进行的：若中途出错，本次导入不会保存任何一行，可修正文件后重新导入。"),
  h2("编辑与删除学校"),
  bulletItem("在学校列表中点击某一行的「编辑」，可修改学校名称（必填）和欣欣学校名称（可选），点击「保存」生效；学校编号不能修改。"),
  bulletItem("「删除」仅超级管理员可见，删除前需确认。仍有账号属于该学校时无法删除，系统会提示账号数量，需先在「用户管理」中为这些账号更换学校。"),
  bulletItem("列表上方的搜索框可按学校编号、学校名称或欣欣学校名称查找学校。")
);

// A clickable term -> location link, shared shape by both 目录 entries and
// 索引 entries below -- an InternalHyperlink jumping to the target
// heading's Bookmark id, styled like a conventional blue/underlined link so
// it visually reads as clickable even before a viewer's own hyperlink cursor
// confirms it.
const linkParagraph = (text, anchorId, opts = {}) =>
  new Paragraph({
    indent: opts.indent ? { left: opts.indent } : undefined,
    spacing: { after: opts.after || 80 },
    children: [
      new InternalHyperlink({
        anchor: anchorId,
        children: [
          new TextRun({
            text,
            bold: !!opts.bold,
            color: LINK_COLOR,
            underline: { type: UnderlineType.SINGLE },
          }),
        ],
      }),
    ],
  });

// ============================================================
// 索引 (back-matter term index) -- grouped by pinyin initial, each term
// linking to the exact heading (by its exact text, via bmFor) where that
// topic is covered. Deliberately built from real heading text rather than a
// separate hand-maintained id map, so a later heading reword breaks this
// loudly (bmFor throws) instead of silently linking to the wrong place.
// ============================================================
const INDEX_GROUPS = [
  {
    letter: "A",
    terms: [
      ["AI 点评", "九、AI 评审（AI 点评）"],
      ["AI 设计分数", "九、AI 评审（AI 点评）"],
      ["AI 实施分数", "九、AI 评审（AI 点评）"],
      ["AI 分数·计算方式", "九、AI 评审（AI 点评）"],
      ["AI 实施点评标准", "九、AI 评审（AI 点评）"],
      ["AI 讨论", "十一、AI 讨论"],
    ],
  },
  {
    letter: "B",
    terms: [
      ["保存草稿", "三、保存（保存草稿）"],
      ["编辑", "七、编辑"],
    ],
  },
  {
    letter: "C",
    terms: [
      ["草稿 / 已提交 / 已点评（状态）", "状态说明"],
      ["创建课程设计", "一、创建课程设计"],
    ],
  },
  {
    letter: "D",
    terms: [
      ["待迁移标签", "什么时候会看到迁移提示"],
      ["待手动整理标签", "「手动迁移内容」板块"],
      ["导出对话（欣欣小助手）", "导出对话"],
      ["点评轨迹与历史", "十、评审轨迹与历史"],
    ],
  },
  { letter: "G", terms: [["管理员点评", "八、专家评审"]] },
  {
    letter: "H",
    terms: [
      ["恢复课程设计", "二、删除与恢复课程设计（回收站）"],
      ["回收站", "二、删除与恢复课程设计（回收站）"],
      ["话题（教师分享）", "话题由管理员维护"],
    ],
  },
  {
    letter: "J",
    terms: [
      ["教师分享", "十六、教师分享"],
      ["教师分享·发布", "发布分享"],
      ["教师分享·搜索（话题 / 教师 / 学校）", "浏览与搜索分享"],
      ["教师分享·修改与删除", "修改与删除分享"],
      ["结束日期（调整范围）", "七、编辑"],
      ["教师反思质量（附加分）", "九、AI 评审（AI 点评）"],
    ],
  },
  {
    letter: "K",
    terms: [
      ["开始日期", "七、编辑"],
      ["课程设计文件上传", "1. 课程设计文件上传（覆盖 WHY/WHAT/HOW 及分课时设计）"],
      ["课程实施文件上传", "2. 课程实施文件上传（覆盖某一课时的实施记录）"],
    ],
  },
  { letter: "M", terms: [["模板迁移", "十四、模板迁移"]] },
  { letter: "N", terms: [["内容已更新标签", "十、评审轨迹与历史"]] },
  { letter: "Q", terms: [["全选", "主要功能"]] },
  {
    letter: "S",
    terms: [
      ["删除课程设计", "二、删除与恢复课程设计（回收站）"],
      ["手机上使用", "在手机上使用"],
      ["手动迁移内容", "「手动迁移内容」板块"],
      ["上传进度与剩余时间", "3. 支撑材料上传（执行阶段辅助材料，可多文件/整文件夹）"],
      ["上传期间不会超时退出", "3. 支撑材料上传（执行阶段辅助材料，可多文件/整文件夹）"],
      ["实施质量评价指标体系", "九、AI 评审（AI 点评）"],
    ],
  },
  {
    letter: "T",
    terms: [
      ["停用", "二、删除与恢复课程设计（回收站）"],
      ["提交待点评", "四、提交（提交待点评）"],
      ["讨论（与欣欣小助手讨论点评）", "十一、AI 讨论"],
    ],
  },
  {
    letter: "X",
    terms: [
      ["下载（课程设计 / 实施文件）", "课程设计文件 / 课程实施文件"],
      ["下载全部课时实施记录", "课程设计文件 / 课程实施文件"],
      ["学习资源库", "十五、学习资源库"],
      ["学校管理", "十七、学校管理"],
      ["学校·批量导入（Excel）", "从 Excel 批量导入"],
      ["学校·显示方式（学校名称）", "学校的显示方式"],
      ["学习资源库·标签页", "每个主题下的四个标签页"],
      ["新建文件夹", "主要功能"],
      ["欣欣小助手", "十二、AI 聊天助手「欣欣小助手」"],
      ["欣欣小助手·历史对话", "面板操作"],
      ["欣欣小助手·使用范围", "使用范围与上下文"],
      ["欣欣小助手·小助手按钮（针对某一栏提问）", "针对某一栏提问（小助手按钮）"],
      ["小助手按钮（针对某一栏提问）", "针对某一栏提问（小助手按钮）"],
      ["欣欣小助手·代办操作", "代办操作"],
      ["欣欣小助手·进度卡片", "耗时较长的请求"],
      ["欣欣小助手·起草课程设计", "代办操作"],
      ["欣欣小助手·上传附件", "上传附件"],
      ["欣欣小助手·导出对话", "导出对话"],
    ],
  },
  {
    letter: "Y",
    terms: [
      ["移动到...", "主要功能"],
      ["永久删除", "二、删除与恢复课程设计（回收站）"],
      ["优秀案例", "二、删除与恢复课程设计（回收站）"],
      ["预览", "六、下载"],
    ],
  },
  {
    letter: "Z",
    terms: [
      ["专家评审", "八、专家评审"],
      ["支撑材料", "十三、执行阶段支撑材料管理"],
      ["支撑材料上传", "3. 支撑材料上传（执行阶段辅助材料，可多文件/整文件夹）"],
      ["支撑材料下载", "支撑材料"],
      ["状态说明", "状态说明"],
      ["总结", "总结"],
    ],
  },
];

push(
  h1("索引"),
  p("按拼音首字母分组；点击词条可跳转到手册中对应位置。"),
  ...INDEX_GROUPS.flatMap((group) => [
    new Paragraph({
      heading: HeadingLevel.HEADING_3,
      spacing: { before: 200, after: 80 },
      children: [new TextRun({ text: group.letter, bold: true, color: GREEN })],
    }),
    ...group.terms.map(([term, targetHeading]) => linkParagraph(term, bmFor(targetHeading), { indent: 200 })),
  ])
);

// ============================================================
// 目录 -- spliced in at tocInsertIndex (right after the cover page, before
// 前言), built only now that every heading in the document (索引's own
// included) has registered itself. H2 entries render indented and smaller
// than their parent H1.
// ============================================================
const tocChildren = [
  new Paragraph({ pageBreakBefore: true, heading: HeadingLevel.HEADING_1, spacing: { after: 240 }, text: "目录" }),
  p("点击章节标题可跳转到手册中对应位置。"),
  ...tocEntries.map((entry) =>
    linkParagraph(entry.text, entry.id, {
      indent: entry.level === 2 ? 400 : 0,
      after: entry.level === 2 ? 60 : 120,
      bold: entry.level === 1,
    })
  ),
];
children.splice(tocInsertIndex, 0, ...tocChildren);

// Page margins set explicitly (rather than left to docx's own default) so
// TABLE_WIDTH's "safely inside the margins" comment above stays true even
// if that default ever changes.
const buildTeacherManualDocument = () =>
  new Document({
    sections: [
      {
        properties: {
          page: { margin: { top: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN, right: PAGE_MARGIN } },
        },
        children,
      },
    ],
  });

const generateTeacherManualBuffer = async () => Packer.toBuffer(buildTeacherManualDocument());

module.exports = { generateTeacherManualBuffer };
