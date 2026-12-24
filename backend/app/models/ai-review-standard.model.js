module.exports = (sequelize, Sequelize) => {
  // One row per generated AI 点评标准 (scoring rubric synthesized from
  // 学习资源库 -- see services/aiReviewStandard.js). The newest row is the
  // active standard; older rows are kept so every AI score can reference the
  // exact standard version it was produced under.
  const AiReviewStandard = sequelize.define(
    "aiReviewStandard",
    {
      id: {
        type: Sequelize.BIGINT,
        primaryKey: true,
        autoIncrement: true,
      },
      // 'design' = AI 设计点评标准 (the 计划); 'execution' = AI 实施点评标准
      // (the 实施) -- see services/aiKinds.js. The newest row of a kind is
      // that kind's active standard.
      kind: {
        type: Sequelize.ENUM("design", "execution"),
        allowNull: false,
        defaultValue: "design",
      },
      content: {
        // { title, overview, totalScore, dimensions: [{ name, weight,
        //   description, criteria: [], levels: [{ range, descriptor }] }],
        //   scoringNotes: [] }
        type: Sequelize.JSON,
        allowNull: false,
      },
      sourceTopicIds: {
        type: Sequelize.JSON, // material_topics ids the standard was synthesized from
      },
      aiModel: {
        type: Sequelize.STRING(128),
      },
      // Which 学习资源库 material an AI-generated version was built from --
      // knowledgeTree.js#buildContext's provenance: { anchors, verbatim,
      // summarized, background, topicIds, ... }. NULL for human revisions
      // and for versions generated before the knowledge tree existed.
      retrieval: {
        type: Sequelize.JSON,
      },
      createdBy: {
        // FK users; NULL if that user was later deleted. For an 'ai' row
        // it's only who clicked 生成 (audit, never displayed); for a 'human'
        // row it's the operator who revised it, shown alongside the version.
        type: Sequelize.BIGINT,
      },
      // 'ai' = synthesized from 学习资源库; 'human' = an expert/admin's
      // override of the version named by baseId.
      source: {
        type: Sequelize.ENUM("ai", "human"),
        allowNull: false,
        defaultValue: "ai",
      },
      baseId: {
        type: Sequelize.BIGINT, // the version a 'human' revision was edited from
      },
      changeNote: {
        type: Sequelize.TEXT, // operator's 修订说明
      },
      cautions: {
        // What the operator was shown and saved anyway -- { structural: [...],
        // ai: { summary, items: [{ dimension, severity, change, message }] } }
        // (see aiReviewStandard.js#checkRevision).
        type: Sequelize.JSON,
      },
    },
    {
      tableName: "ai_review_standards",
      freezeTableName: true,
    }
  );

  return AiReviewStandard;
};
