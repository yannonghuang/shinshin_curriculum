"use strict";

// 结束日期 (see app/services/planDates.js): only a teacher's adjustment is
// stored; NULL means the default end date of the plan's 年份/学季.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("plans", "end_date", { type: Sequelize.DATEONLY, allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("plans", "end_date");
  },
};
