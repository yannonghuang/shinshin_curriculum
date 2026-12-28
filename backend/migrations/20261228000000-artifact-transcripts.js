"use strict";

// What an uploaded picture shows, read by an AI vision model outside the app
// (scripts/importImageTranscripts.js): the handwriting on a worksheet or a
// student's essay, a short description, and whether it is evidence of what
// students did. The 实施 AI score/review reads these with the 课时's other
// 支撑材料 (planContext.js#transcriptLines); teachers never see them.
// One row per artifact; content_hash lets duplicate uploads reuse a reading.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("artifact_transcripts", {
      id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true },
      artifact_id: {
        type: Sequelize.BIGINT,
        allowNull: false,
        unique: true,
        references: { model: "artifacts", key: "id" },
        onDelete: "CASCADE",
      },
      content_hash: { type: Sequelize.STRING(64), allowNull: false },
      kind: { type: Sequelize.STRING(32), allowNull: false },
      description: { type: Sequelize.TEXT, allowNull: true },
      handwritten: { type: Sequelize.TEXT, allowNull: true },
      printed: { type: Sequelize.TEXT, allowNull: true },
      evidence: { type: Sequelize.TEXT, allowNull: true },
      ai_model: { type: Sequelize.STRING(128), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.NOW },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.NOW },
    });
    await queryInterface.addIndex("artifact_transcripts", ["content_hash"]);
  },

  async down(queryInterface) {
    await queryInterface.dropTable("artifact_transcripts");
  },
};
