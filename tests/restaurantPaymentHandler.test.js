const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const restaurantModel = require('../models/restaurantModel');

const originalWithTransaction = db.withTransaction;
const originalEnsureRestaurantSchema = restaurantModel.ensureRestaurantSchema;
const insertedInvoices = [];
const invoiceItems = [];
const insertedPayments = [];
const financialTransactions = [];
let orderStatusUpdated = false;

const fakeConnection = {
  async query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.startsWith('SELECT id, client_id, table_id, montant_total, statut FROM orders')) {
      return [[{ id: 8, client_id: null, table_id: null, montant_total: 100, statut: 'SERVIE' }], []];
    }
    if (normalized.startsWith('SELECT id, montant FROM payments')) return [[], []];
    if (normalized.startsWith('INSERT INTO invoices')) {
      insertedInvoices.push(params);
      return [{ insertId: 70 + insertedInvoices.length }, []];
    }
    if (normalized.startsWith('INSERT INTO invoice_items')) {
      invoiceItems.push(params);
      return [{ insertId: invoiceItems.length }, []];
    }
    if (normalized.startsWith('INSERT INTO payments')) {
      insertedPayments.push(params);
      return [{ insertId: 50 + insertedPayments.length }, []];
    }
    if (normalized.startsWith('UPDATE orders SET statut')) {
      orderStatusUpdated = true;
      return [{ affectedRows: 1 }, []];
    }
    if (normalized.startsWith('INSERT INTO financial_transactions')) {
      financialTransactions.push(params);
      return [{ insertId: financialTransactions.length }, []];
    }
    throw new Error(`Unexpected SQL in restaurant payment test: ${normalized}`);
  },
};

db.withTransaction = async (callback) => callback(fakeConnection);
restaurantModel.ensureRestaurantSchema = async () => {};
const { processPaymentHandler } = require('../controllers/restaurantController');

test.after(() => {
  db.withTransaction = originalWithTransaction;
  restaurantModel.ensureRestaurantSchema = originalEnsureRestaurantSchema;
});

test('payment handler persists a split payment and records each method in finance', async () => {
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };

  await processPaymentHandler({
    body: {
      order_id: 8,
      modes_paiement: [
        { moyen_paiement: 'ESPECES', montant: 60 },
        { moyen_paiement: 'TPE', montant: 40 },
      ],
    },
  }, response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.moyen_paiement, 'MULTI');
  assert.equal(response.body.data.montant, 100);
  assert.deepEqual(insertedInvoices.map((invoice) => invoice.slice(1)), [[60, 'PAYEE'], [40, 'PAYEE']]);
  assert.deepEqual(invoiceItems.map((item) => [item[1], item[2]]), [
    ['Paiement commande restaurant #8 - ESPECES', 60],
    ['Paiement commande restaurant #8 - TPE', 40],
  ]);
  assert.deepEqual(insertedPayments.map((payment) => [payment[1], payment[2], payment[3]]), [
    [71, 60, 'ESPECES'],
    [72, 40, 'TPE'],
  ]);
  assert.deepEqual(response.body.data.payments.map((payment) => payment.invoice_id), [71, 72]);
  assert.deepEqual(financialTransactions.map((transaction) => [transaction[1], transaction[2]]), [
    [60, 'ESPECES'],
    [40, 'TPE'],
  ]);
  assert.equal(orderStatusUpdated, true);
});
