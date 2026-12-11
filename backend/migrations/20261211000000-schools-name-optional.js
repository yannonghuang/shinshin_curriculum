"use strict";

// 学校管理 (services/schools.js): a school added or imported needs only a
// code and an address -- its name is optional, since schools are shown by
// address everywhere. Existing rows all have a name and keep it.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn("schools", "name", {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.query("UPDATE schools SET name = COALESCE(address, '') WHERE name IS NULL");
    await queryInterface.changeColumn("schools", "name", {
      type: Sequelize.STRING(255),
      allowNull: false,
    });
  },
};
