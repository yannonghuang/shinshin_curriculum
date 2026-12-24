"use strict";

// AI 实施点评标准 / AI 实施打分加点评 (see services/aiKinds.js): the AI
// standards and scores now come in two kinds -- 'design' (the 计划, as
// before; every existing row) and 'execution' (the 实施).
module.exports = {
  async up(queryInterface, Sequelize) {
    for (const table of ["ai_review_standards", "ai_plan_scores"]) {
      await queryInterface.addColumn(table, "kind", {
        type: Sequelize.ENUM("design", "execution"),
        allowNull: false,
        defaultValue: "design",
      });
    }
    await queryInterface.addIndex("ai_plan_scores", ["plan_id", "kind"], { name: "ai_plan_scores_plan_kind" });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex("ai_plan_scores", "ai_plan_scores_plan_kind");
    for (const table of ["ai_review_standards", "ai_plan_scores"]) {
      await queryInterface.removeColumn(table, "kind");
    }
  },
};
