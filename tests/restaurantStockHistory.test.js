const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');

const originalQuery = db.pool.query;
const originalWithTransaction = db.withTransaction;
const stock = require('../models/stockModel');
const originalRecordMovement = stock.recordMovement;
const originalEnsureStockSchema = stock.ensureStockSchema;
const movementCalls = [];
stock.ensureStockSchema = async () => {};
db.withTransaction = async (callback) => callback({
  async query(sql) {
    if (sql.includes('SELECT * FROM stocks')) return [[{ id: 4, product_id: 12, location_id: 2, quantite: 7 }], []];
    if (sql.includes('DELETE FROM stocks')) return [{ affectedRows: 1 }, []];
    throw new Error(`Unexpected SQL in stock history test: ${sql}`);
  },
});
stock.recordMovement = async (movement) => { movementCalls.push(movement); };
const { restaurantStockMovementsHandler, removeRestaurantStockHandler } = require('../controllers/restaurantController');

test.after(() => {
  db.pool.query = originalQuery;
  db.withTransaction = originalWithTransaction;
  stock.recordMovement = originalRecordMovement;
  stock.ensureStockSchema = originalEnsureStockSchema;
});

test('ingredient movement history supports filters and pagination metadata', async () => {
  const statements = [];
  db.pool.query = async (sql, params) => {
    statements.push({ sql: sql.replace(/\s+/g, ' '), params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 3 }], []];
    return [[{
      id: 21,
      product_nom: 'Farine',
      type_mouvement: 'ENTREE',
      quantite: 10,
      motif: 'Livraison',
      user_nom: 'Gestionnaire',
      stock_before: 5,
      stock_after_calculated: 15,
    }], []];
  };
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };

  await restaurantStockMovementsHandler({
    query: { location_id: '2', q: 'Farine', type: 'ENTREE', limit: '1', offset: '1' },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.meta.total, 3);
  assert.equal(response.body.meta.limit, 1);
  assert.equal(response.body.meta.offset, 1);
  assert.equal(response.body.data[0].motif, 'Livraison');
  assert.deepEqual(statements[0].params, ['RESTAURANT', 'MATIERE_PREMIERE', '%Farine%', 'ENTREE', 2]);
  assert.deepEqual(statements[1].params, ['RESTAURANT', 'MATIERE_PREMIERE', '%Farine%', 'ENTREE', 2, 1, 1]);
  assert.match(statements[1].sql, /stock_after_calculated/);
  assert.match(statements[1].sql, /user_nom/);
});

test('dedicated accompaniment stock movement history filters consumables separately', async () => {
  const statements = [];
  db.pool.query = async (sql, params) => {
    statements.push({ sql: sql.replace(/\s+/g, ' '), params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }], []];
    return [[], []];
  };
  const response = {
    statusCode: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.statusCode = 200; this.body = body; return this; },
  };

  await restaurantStockMovementsHandler({ query: { type_produit: 'CONSOMMABLE' } }, response);

  assert.equal(response.body.meta.total, 0);
  assert.deepEqual(statements[0].params, ['RESTAURANT_EXTRA', 'CONSOMMABLE']);
  assert.match(statements[0].sql, /p\.type_produit = \?/);
});

test('removing an ingredient stock row records its remaining quantity as an outbound movement', async () => {
  const response = {
    statusCode: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    send() { return this; },
  };

  await removeRestaurantStockHandler({
    query: { product_id: '12', location_id: '2' },
    user: { id_admin: 9 },
  }, response);

  assert.equal(response.statusCode, 204);
  assert.equal(movementCalls.length, 1);
  assert.equal(movementCalls[0].productId, 12);
  assert.equal(movementCalls[0].type, 'SORTIE');
  assert.equal(movementCalls[0].quantite, 7);
  assert.equal(movementCalls[0].motif, 'Suppression de la ligne de stock');
  assert.equal(movementCalls[0].userId, 9);
  assert.ok(movementCalls[0].conn);
});
