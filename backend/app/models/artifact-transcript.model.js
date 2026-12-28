// See migrations/20261228000000-artifact-transcripts.js.
module.exports = (sequelize, Sequelize) =>
  sequelize.define(
    "artifactTranscript",
    {
      id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true },
      artifactId: { type: Sequelize.BIGINT, allowNull: false, unique: true },
      contentHash: { type: Sequelize.STRING(64), allowNull: false },
      // worksheet | student_work | class_photo | chat_screenshot | slide | other
      kind: { type: Sequelize.STRING(32), allowNull: false },
      description: { type: Sequelize.TEXT },
      handwritten: { type: Sequelize.TEXT },
      printed: { type: Sequelize.TEXT },
      evidence: { type: Sequelize.TEXT },
      aiModel: { type: Sequelize.STRING(128) },
    },
    { tableName: "artifact_transcripts", freezeTableName: true }
  );
