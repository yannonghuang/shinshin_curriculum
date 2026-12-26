"use strict";

// The 附加维度「教师反思质量」 of an AI 实施分数 is scored on its own, out of
// 5, beside the 100 (see aiPlanEvaluation.js#reconcileBonus).
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("ai_plan_scores", "bonus_score", { type: Sequelize.DECIMAL(3, 1), allowNull: true });
    await queryInterface.addColumn("ai_plan_scores", "bonus", { type: Sequelize.JSON, allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("ai_plan_scores", "bonus");
    await queryInterface.removeColumn("ai_plan_scores", "bonus_score");
  },
};
