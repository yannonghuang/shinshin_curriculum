// Saves AI readings of uploaded pictures into artifact_transcripts.
//
//   node scripts/importImageTranscripts.js transcripts.json [--dry-run]
//
// transcripts.json: [{ artifactId, contentHash, kind, description,
// handwritten, printed, evidence, aiModel }] -- produced outside the app
// (a vision model reads each picture once; contentHash lets duplicate uploads
// share one reading). Rows are upserted by artifactId; artifacts that no
// longer exist are skipped. The 实施 AI score/review reads these through
// planContext.js#transcriptLines.
const fs = require("fs");
const db = require("../app/models");

const KINDS = ["worksheet", "student_work", "slide", "chat_screenshot", "class_photo", "other"];

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) throw new Error("usage: node scripts/importImageTranscripts.js transcripts.json [--dry-run]");
  const dryRun = flag === "--dry-run";
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  const ids = rows.map((r) => r.artifactId);
  const existing = new Set((await db.artifact.findAll({ where: { id: ids }, attributes: ["id"] })).map((a) => String(a.id)));
  let saved = 0;
  let skipped = 0;
  for (const r of rows) {
    if (!existing.has(String(r.artifactId)) || !r.contentHash || !KINDS.includes(r.kind)) {
      skipped += 1;
      continue;
    }
    if (!dryRun) {
      await db.artifactTranscript.upsert({
        artifactId: r.artifactId,
        contentHash: r.contentHash,
        kind: r.kind,
        description: r.description || null,
        handwritten: r.handwritten || null,
        printed: r.printed || null,
        evidence: r.evidence || null,
        aiModel: r.aiModel || null,
      });
    }
    saved += 1;
  }
  console.log(`${dryRun ? "[dry run] would save" : "saved"} ${saved}, skipped ${skipped}`);
}

main()
  .then(() => db.sequelize.close())
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
