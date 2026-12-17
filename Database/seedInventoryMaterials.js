const { pool, withTransaction } = require('../config/db');

const groups = [
  {
    code: 'DIV',
    category: 'Matériel divers',
    location: 'Salle de conférence',
    sourceModule: 'HOTEL',
    items: [
      ['Vidéo-projecteur', 1],
      ['Microphone', 6],
      ['Prise multiple', 12],
    ],
  },
  {
    code: 'BAR',
    category: 'Matériel - Bar et boissons',
    location: 'Bar & Lounge',
    sourceModule: 'BAR',
    items: [
      ['Verre à pied PM', 5],
      ['Verre à pied GM', 7],
      ['Verre Coca', 5],
      ['Verre à bière', 13],
      ['Verre à whisky', 13],
      ['Tumbler long', 223],
      ['Tumbler à table GM', 13],
      ['Tumbler à table PM', 4],
      ['Verre à martini', 15],
      ['Verre à Eau vive', 1],
      ['Verre beaufort', 3],
      ['Verre gold à pied', 11],
      ['Flute à champagne', 18],
      ['Verre à cocktail', 1],
      ['Chope à jus PM', 2],
      ['Chope à jus GM', 1],
      ['Carafe à jus', 16],
      ['Petit carafe', 1],
      ['Shaker', 2],
      ['Pichet 50', 2],
      ['Doseur', 1],
      ['Bocal à breffe', 2],
      ['Bocal à Rhum MM', 4],
      ['Bocal à Rhum GM', 4],
      ['Blender', 1],
    ],
  },
  {
    code: 'CAF',
    category: 'Matériel - Petit-déjeuner et service café',
    location: 'Restaurant',
    sourceModule: 'RESTAURANT',
    items: [
      ['Tasse', 102],
      ['Sous-tasse PM', 82],
      ['Sous-tasse GM', 2],
      ['Tasse Sega', 6],
      ['Sous-tasse Sega', 11],
      ['Tasse Lavazza PM', 7],
      ['Sous-tasse Lavazza PM', 13],
      ['Tasse Lavazza GM', 2],
      ['Sous-tasse Lavazza GM', 5],
      ['Laitière', 9],
      ['Cafetière PM', 6],
      ['Cafetière moyenne', 11],
      ['Cafetière GM', 3],
      ['Cafetière inox', 3],
      ['Bocal en verre GM', 2],
      ['Bocal à sucre en alu', 13],
      ['Poivrière', 15],
      ['Salière', 15],
      ['Saucière 2 compartiments', 4],
      ['Saucière 3 compartiments', 4],
      ['Bouilloire', 2],
      ['Machine à café LAVAZZA', 2],
      ['Sous tasse carré', 3],
    ],
  },
  {
    code: 'SRV',
    category: 'Matériel - Couverts et matériel de service',
    location: 'Restaurant',
    sourceModule: 'RESTAURANT',
    items: [
      ['Couteau de table', 137],
      ['Fourchette de table', 82],
      ['Cuillère à soupe', 73],
      ['Cuillère à café', 119],
      ['Couteau à steak', 63],
      ['Couteau à poisson', 5],
      ['Fourchette à poisson', 5],
      ['Couteau service room', 21],
      ['Fourchette service room', 10],
      ['Couteau GM', 2],
      ['Ouvre bouteille de vin', 1],
      ['Décapsuleur', 8],
      ['Entonnoir', 1],
      ['Passoire PM', 1],
      ['Rappe en inox', 1],
      ['Bâton à cocktail (en bois)', 1],
      ['Planche à découper (en bois)', 1],
      ['Seau à glaçon PM (en inox)', 4],
      ['Plateau de service rond', 9],
      ['Plateau de service rectangulaire', 3],
    ],
  },
  {
    code: 'CUIS',
    category: 'Matériel - Cuisine',
    location: 'Restaurant',
    sourceModule: 'RESTAURANT',
    items: [
      ['Assiette PM', 42],
      ['Assiette GM', 162],
      ['Bol PM', 90],
      ['Bol GM', 62],
      ['Friteuse à 2 bacs', 1],
      ['Planche à découper', 7],
      ['Marmite PM', 8],
      ['Marmite GM', 6],
      ['Casserole', 9],
      ['Poêle PM', 6],
      ['Poêle GM', 8],
      ['Ramequin', 63],
      ['Saucière', 38],
      ['Cul de poule', 3],
      ['Fouet', 2],
      ['Rouleau à pâtisserie', 1],
      ['Coupe pâte', 1],
      ['Cuvette en plastique', 5],
      ['Rappe', 1],
      ['Chinois de cuisine', 1],
      ['Bac de congélation', 20],
      ['Couteau de cuisine', 5],
      ['Rice cooker', 1],
      ['Trancheuse', 1],
      ['Bac gastro', 10],
      ['Passoire', 5],
      ['Cloche de service', 1],
      ['Grillade plancha', 1],
      ['Assiette creuse', 19],
      ['Marteau à steak', 1],
      ['Pétrin', 1],
      ['Salamandre', 1],
      ['Four électrique', 2],
      ['Four à micro-ondes', 1],
      ['Balance électronique', 2],
      ['Ventilateur', 1],
      ['Machine à gaufre', 1],
    ],
  },
];

class SeedInventoryMaterials {
  getGroups() {
    return groups;
  }

  async run() {
    const result = await withTransaction(async (connection) => {
      const locationIds = new Map();
      const categoryIds = new Map();
      const summary = { productsCreated: 0, productsSkipped: 0, stocksCreated: 0, stocksSkipped: 0 };

      const [materialTypes] = await connection.query(
        'SELECT id FROM product_types WHERE nom = ? LIMIT 1',
        ['MATERIEL']
      );
      if (!materialTypes.length) {
        await connection.query(
          'INSERT INTO product_types (nom, description) VALUES (?, ?)',
          ['MATERIEL', 'Matériel et équipements suivis en stock']
        );
      }

      for (const group of groups) {
        let locationId = locationIds.get(group.location);
        if (!locationId) {
          const [locations] = await connection.query(
            'SELECT id FROM stock_locations WHERE nom = ? LIMIT 1',
            [group.location]
          );
          if (locations.length) {
            locationId = locations[0].id;
          } else {
            const [inserted] = await connection.query(
              'INSERT INTO stock_locations (nom) VALUES (?)',
              [group.location]
            );
            locationId = inserted.insertId;
          }
          locationIds.set(group.location, locationId);
        }

        let categoryId = categoryIds.get(group.category);
        if (!categoryId) {
          const [categories] = await connection.query(
            'SELECT id FROM categories WHERE nom = ? LIMIT 1',
            [group.category]
          );
          if (categories.length) {
            categoryId = categories[0].id;
          } else {
            const [inserted] = await connection.query(
              'INSERT INTO categories (nom) VALUES (?)',
              [group.category]
            );
            categoryId = inserted.insertId;
          }
          categoryIds.set(group.category, categoryId);
        }

        for (const [index, [name, quantity]] of group.items.entries()) {
          const code = `MAT_${group.code}_${String(index + 1).padStart(2, '0')}`;
          const [products] = await connection.query(
            'SELECT id FROM products WHERE code = ? LIMIT 1',
            [code]
          );
          let productId;
          if (products.length) {
            productId = products[0].id;
            summary.productsSkipped++;
          } else {
            const [inserted] = await connection.query(
              `INSERT INTO products
                 (category_id, code, nom, unite, prix_achat, prix_vente, actif, type_produit, source_module)
               VALUES (?, ?, ?, 'pièce', NULL, NULL, 1, 'MATERIEL', ?)`,
              [categoryId, code, name, group.sourceModule]
            );
            productId = inserted.insertId;
            summary.productsCreated++;
          }

          const [stocks] = await connection.query(
            'SELECT id FROM stocks WHERE product_id = ? AND location_id = ? LIMIT 1',
            [productId, locationId]
          );
          if (stocks.length) {
            summary.stocksSkipped++;
          } else {
            await connection.query(
              'INSERT INTO stocks (product_id, location_id, quantite) VALUES (?, ?, ?)',
              [productId, locationId, quantity]
            );
            summary.stocksCreated++;
          }
        }
      }

      return summary;
    });

    console.log('Seed du matériel terminé :', result);
    return result;
  }
}

if (require.main === module) {
  new SeedInventoryMaterials()
    .run()
    .then(() => pool.end())
    .catch(async (error) => {
      console.error('Erreur lors du seed du matériel :', error);
      await pool.end();
      process.exitCode = 1;
    });
}

module.exports = SeedInventoryMaterials;
