"use strict";

// Fingerprint of the chunks a knowledge_source_summaries row was summarized
// from (knowledgeTree.js#chunksHash). Lets a re-index (重建资料索引 /
// rebuildKnowledgeTree.js) skip the summary LLM call for a file whose
// extracted text hasn't changed. NULL on existing rows: their first re-index
// summarizes once more and records it.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("knowledge_source_summaries", "content_hash", {
      type: Sequelize.STRING(64),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("knowledge_source_summaries", "content_hash");
  },
};
