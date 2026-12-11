module.exports = (sequelize, Sequelize) => {
  const School = sequelize.define(
    "school",
    {
      code: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: false,
      },
      // Optional: schools are shown by address (services/schools.js#
      // schoolLabel); 学校管理 requires only a code and an address.
      name: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      address: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
    },
    {
      tableName: "schools",
      freezeTableName: true,
      // Static seed lookup table (id/code, name, address) -- no created_at/
      // updated_at columns, matching role.model.js's same pattern.
      timestamps: false,
    }
  );

  return School;
};
