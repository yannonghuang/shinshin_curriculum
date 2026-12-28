// Which uploaded pictures still need an AI reading (artifact_transcripts).
//
//   node scripts/listPendingImageTranscripts.js [planId...]
//
// Prints JSON: { at, pending: [{ artifactId, planId, lesson, path, name }],
// knownHashes: [...] }. A picture is pending when it has no
// artifact_transcripts row -- the table itself is the record of what has been
// read, so a run picks up only pictures uploaded since. knownHashes lets the
// runner reuse an existing reading when a new upload is the same file
// (importImageTranscripts.js's "reuse" rows). Used by
// scripts/image-transcripts/run.js.
const { QueryTypes } = require("sequelize");
const db = require("../app/models");

async function main() {
  const planIds = process.argv.slice(2).map(Number).filter(Boolean);
  const pending = await db.sequelize.query(
    `select a.id artifactId, a.plan_id planId, a.lesson_index lesson, a.attachment_path path, a.attachment_name name
       from artifacts a left join artifact_transcripts t on t.artifact_id = a.id
      where a.category = '图片' and t.id is null ${planIds.length ? "and a.plan_id in (:planIds)" : ""}
      order by a.plan_id, a.id`,
    { type: QueryTypes.SELECT, replacements: { planIds } }
  );
  const known = await db.sequelize.query("select distinct content_hash h from artifact_transcripts", { type: QueryTypes.SELECT });
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), pending, knownHashes: known.map((r) => r.h) }));
}

main()
  .then(() => db.sequelize.close())
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
