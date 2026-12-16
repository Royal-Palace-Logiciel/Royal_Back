const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');

const originalQuery = db.pool.query;
const calls = [];

db.pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  calls.push(normalized);
  if (normalized.startsWith('CREATE TABLE IF NOT EXISTS alcool_orders')) return [{}, []];
  if (normalized.startsWith('CREATE TABLE IF NOT EXISTS alcool_order_items')) return [{}, []];
  if (normalized === 'SELECT * FROM alcool_orders ORDER BY created_at DESC') {
    return [[{
      id: 12,
      client_name: 'Client test',
      table_id: 3,
      nombre_personnes: 2,
      moyen_paiement: 'ESPECES',
      statut: 'ENCAISSEE',
      montant_total: '24000.00',
      created_at: '2026-12-16 10:00:00',
    }], []];
  }
  if (normalized === 'SELECT * FROM alcool_order_items WHERE order_id IN (?) ORDER BY id ASC') {
    return [[{ id: 4, order_id: 12, nom: 'Vin', quantite: 2, prix: '12000.00' }], []];
  }
  throw new Error(`Unexpected SQL in alcohol order test: ${normalized}`);
};

const { listBarOrdersHandler } = require('../controllers/alcoolController');

test.after(() => {
  db.pool.query = originalQuery;
});

test('alcohol order history initializes tables and returns order items', async () => {
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };

  await listBarOrdersHandler({ query: {} }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(calls[0].startsWith('CREATE TABLE IF NOT EXISTS alcool_orders'), true);
  assert.equal(calls[1].startsWith('CREATE TABLE IF NOT EXISTS alcool_order_items'), true);
  assert.deepEqual(response.body.data[0].items, [{ nom: 'Vin', quantite: 2, prix: 12000 }]);
});
