const { pool, withTransaction } = require('../config/db');

const equipments = [
  {
    nom: 'Blender',
    categorie: 'Appareils de bar',
    description: 'Blender utilisé pour la préparation des boissons.',
    quantite: 1,
    etat: 'EN_SERVICE',
    legacyProductCode: 'MAT_BAR_25',
  },
];

class SeedBarEquipments {
  getEquipments() {
    return equipments;
  }

  async run() {
    const result = await withTransaction(async (connection) => {
      const summary = { equipmentsCreated: 0, equipmentsSkipped: 0, stockRowsMigrated: 0 };

      for (const equipment of equipments) {
        const [[existingEquipment]] = await connection.query(
          'SELECT id FROM bar_equipments WHERE nom = ? AND categorie = ? LIMIT 1',
          [equipment.nom, equipment.categorie]
        );
        const [[legacyProduct]] = await connection.query(
          'SELECT id FROM products WHERE code = ? LIMIT 1',
          [equipment.legacyProductCode]
        );
        let legacyStock = null;

        if (legacyProduct) {
          const [[stockRow]] = await connection.query(
            `SELECT s.id AS stock_id, s.quantite
               FROM stocks s
               INNER JOIN stock_locations l ON l.id = s.location_id
              WHERE s.product_id = ? AND l.nom = ?
              LIMIT 1`,
            [legacyProduct.id, 'Bar & Lounge']
          );
          legacyStock = stockRow || null;
        }

        if (existingEquipment && legacyStock) {
          throw new Error(`L’équipement « ${equipment.nom} » existe déjà alors qu’il reste aussi dans le stock Bar.`);
        }
        if (existingEquipment) {
          summary.equipmentsSkipped += 1;
          continue;
        }

        const quantity = legacyStock ? Number(legacyStock.quantite) : equipment.quantite;
        if (!Number.isInteger(quantity) || quantity < 0) {
          throw new Error(`La quantité de l’équipement « ${equipment.nom} » est invalide.`);
        }

        await connection.query(
          `INSERT INTO bar_equipments (nom, categorie, description, quantite, etat)
           VALUES (?, ?, ?, ?, ?)`,
          [equipment.nom, equipment.categorie, equipment.description, quantity, equipment.etat]
        );
        summary.equipmentsCreated += 1;

        if (legacyStock) {
          await connection.query('DELETE FROM stocks WHERE id = ?', [legacyStock.stock_id]);
          summary.stockRowsMigrated += 1;
        }
      }

      return summary;
    });

    console.log('Seed des équipements du bar terminé :', result);
    return result;
  }
}

if (require.main === module) {
  new SeedBarEquipments()
    .run()
    .then(() => pool.end())
    .catch(async (error) => {
      console.error('Erreur lors du seed des équipements du bar :', error);
      await pool.end();
      process.exitCode = 1;
    });
}

module.exports = SeedBarEquipments;
