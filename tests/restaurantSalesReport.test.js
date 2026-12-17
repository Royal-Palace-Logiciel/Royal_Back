const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const restaurantModel = require('../models/restaurantModel');
const productHistoryModel = require('../models/restaurantProductHistory.model');

const originalQuery = db.pool.query;
const originalEnsureRestaurantSchema = restaurantModel.ensureRestaurantSchema;
const originalGetProductHistory = productHistoryModel.getProductHistory;
let productHistoryFilters;

db.pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.startsWith('SELECT COUNT(*) AS total_payments')) {
    return [[{ total_payments: 1, total_collected: 125000 }], []];
  }
  if (normalized.startsWith('SELECT p.id AS payment_id')) {
    assert.match(normalized, /LEFT JOIN clients c ON c\.id = o\.client_id/);
    assert.match(normalized, /CONVERT\(product\.nom USING utf8mb4\) COLLATE utf8mb4_general_ci AS product_nom/);
    assert.match(normalized, /CONVERT\(category\.nom USING utf8mb4\) COLLATE utf8mb4_general_ci AS category_nom/);
    return [[{
      payment_id: 501,
      invoice_id: 801,
      date_paiement: '2026-12-15 10:30:00',
      montant: '125000.00',
      moyen_paiement: 'ESPECES',
      order_id: 41,
      order_total: '125000.00',
      order_date: '2026-12-15 10:00:00',
      client_id: 17,
      client_nom: 'Rakoto',
      client_prenom: 'Miora',
      location_type: 'TABLE',
      special_person_name: null,
      notes: 'Sans piment',
      table_numero: '4',
      item_id: 91,
      quantite: 1,
      prix_unitaire: '125000.00',
      product_nom: 'Jus',
      category_nom: 'Boissons',
      details: 'legacy payment details',
    }], []];
  }
  if (normalized.startsWith('SELECT r.id AS reservation_id')) return [[], []];
  throw new Error(`Unexpected SQL in restaurant sales report test: ${normalized}`);
};
restaurantModel.ensureRestaurantSchema = async () => {};
productHistoryModel.getProductHistory = async (filters) => {
  productHistoryFilters = filters;
  return [{
    date_vente: '2026-08-03',
    product_id: 12,
    produit: 'Jus',
    categorie: 'Boissons',
    quantite_totale: 4,
  }];
};
const { historyTotalHandler, restaurantSalesQuantitiesHandler } = require('../controllers/restaurantController');

test.after(() => {
  db.pool.query = originalQuery;
  restaurantModel.ensureRestaurantSchema = originalEnsureRestaurantSchema;
  productHistoryModel.getProductHistory = originalGetProductHistory;
});

test('sales history includes invoice, order date, customer and item category details', async () => {
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };

  await historyTotalHandler({ query: { date_debut: '2026-12-15', date_fin: '2026-12-15' } }, response);

  const payment = response.body.data.paid_orders[0];
  assert.equal(response.statusCode, 200);
  assert.equal(payment.invoice_id, 801);
  assert.equal(payment.order_date, '2026-12-15 10:00:00');
  assert.equal(payment.client_id, 17);
  assert.equal(payment.client_nom, 'Rakoto');
  assert.equal(payment.client_prenom, 'Miora');
  assert.equal(payment.notes, 'Sans piment');
  assert.deepEqual(payment.modes_paiement, [{ moyen_paiement: 'ESPECES', montant: 125000 }]);
  assert.equal(payment.items[0].category_nom, 'Boissons');
});

test('monthly sales quantities use paid product history for the selected year', async () => {
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };

  await restaurantSalesQuantitiesHandler({ query: { year: '2026' } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(productHistoryFilters, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
  assert.equal(response.body.data[0].quantite_totale, 4);
});
