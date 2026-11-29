// One-off / occasional: (re)builds the knowledge tree for material that
// already exists -- see services/knowledgeRebuild.js for exactly what that
// does. Idempotent; safe to re-run. Costs about one LLM call per
// non-trivial file.
//
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js --topic 9
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js --summaries-only
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js --embeddings-only
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js --cards-only
//   docker compose exec backend node scripts/rebuildKnowledgeTree.js --force
//
// Files whose re-extracted text is unchanged are skipped (no LLM call, no
// re-embedding); --force reprocesses everything regardless.
//
// --summaries-only skips re-extraction and just (re)summarizes each source
// from the chunks already on file; --embeddings-only just embeds chunks
// that have no vector from the current EMBEDDING_MODEL yet. --cards-only
// just regenerates each topic's 知识卡片 from what's already indexed (one
// LLM call per topic; admin-reviewed cards are left alone). A full run or
// --summaries-only also ends with that step.
const db = require("../app/models");
const { rebuildSources } = require("../app/services/knowledgeRebuild");

const args = process.argv.slice(2);
const topicId = args.includes("--topic") ? Number(args[args.indexOf("--topic") + 1]) : null;
const summariesOnly = args.includes("--summaries-only");
const embeddingsOnly = args.includes("--embeddings-only");
const cardsOnly = args.includes("--cards-only");
const force = args.includes("--force");
const knowledgeIngest = require("../app/services/knowledgeIngest");

async function regenerateCards() {
  const topics = await db.materialTopic.findAll({ where: topicId ? { id: topicId } : {}, order: [["id", "ASC"]] });
  for (const t of topics) {
    const r = await knowledgeIngest.regenerateSkillCard(t.id, { refresh: true });
    console.log(`${r.ok ? "✓" : "-"} 知识卡片 #${t.id} ${t.theme}${r.ok ? "" : `：${r.reason}`}`);
  }
}

async function main() {
  if (cardsOnly) return regenerateCards();
  await rebuildSources({ topicId, summariesOnly, embeddingsOnly, force, log: (line) => console.log(line) });
  if (embeddingsOnly) return;
  await regenerateCards();

  const summaries = await db.knowledgeSourceSummary.findAll({ where: topicId ? { materialTopicId: topicId } : {} });
  const rubrics = summaries.flatMap((s) =>
    (s.contents || []).filter((it) => it.kind === "rubric").map((it) => `《${s.title}》${it.label}`)
  );
  console.log(`\n完成：资料摘要 ${summaries.length} 个；识别出的评价标准 ${rubrics.length} 条：`);
  rubrics.forEach((r) => console.log(`  - ${r}`));
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
