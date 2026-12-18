const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/db');
const { getProductHistory } = require('../models/restaurantProductHistory.model');

const originalQuery = pool.query;

test.after(() => {
  pool.query = originalQuery;
});

test('restaurant product history normalizes UNION text collations', async () => {
  let executedSql;
  let executedParams;
  pool.query = async (sql, params) => {
    executedSql = sql.replace(/\s+/g, ' ').trim();
    executedParams = params;
    return [[{
      date_vente: '2026-12-18',
      product_id: 7,
      produit: 'Pâtes',
      categorie: 'Plats',
      quantite_totale: '3',
      montant_total: '45000.00',
      nb_commandes: '2',
    }], []];
  };

  const history = await getProductHistory({
    dateFrom: '2026-12-18',
    dateTo: '2026-12-18',
    productName: 'Pâtes',
  });

  assert.equal((executedSql.match(/COLLATE utf8mb4_general_ci AS (?:produit|categorie)/g) || []).length, 6);
  assert.match(executedSql, /CONVERT\(COALESCE\(p\.nom, CONCAT\('Produit #', oi\.product_id\)\) USING utf8mb4\) COLLATE utf8mb4_general_ci AS produit/);
  assert.deepEqual(executedParams, [
    '2026-12-18', '2026-12-18', '%Pâtes%',
    '2026-12-18', '2026-12-18', '%Pâtes%',
    '2026-12-18', '2026-12-18', '%Pâtes%',
  ]);
  assert.deepEqual(history, [{
    date_vente: '2026-12-18',
    product_id: 7,
    produit: 'Pâtes',
    categorie: 'Plats',
    quantite_totale: 3,
    montant_total: 45000,
    nb_commandes: 2,
  }]);
});
