const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/db');
const barOrderModel = require('../models/barOrder.model');

const originalQuery = pool.query;
const originalGetConnection = pool.getConnection;
const invoices = [];
const invoiceItems = [];
const payments = [];
const barOrderPayments = [];
const financialTransactions = [];
const order = { id: 17, statut: 'SERVIE', moyen_paiement: 'ESPECES', montant_total: '125.00', client_name: 'Client' };
const connection = {
  async query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.startsWith('SELECT id, statut, moyen_paiement, montant_total, client_name FROM bar_orders')) {
      return [[{ ...order }], []];
    }
    if (normalized.startsWith('INSERT INTO invoices')) {
      invoices.push(params);
      return [{ insertId: 100 + invoices.length }, []];
    }
    if (normalized.startsWith('INSERT INTO invoice_items')) {
      invoiceItems.push(params);
      return [{ insertId: invoiceItems.length }, []];
    }
    if (normalized.startsWith('INSERT INTO payments')) {
      payments.push(params);
      return [{ insertId: 200 + payments.length }, []];
    }
    if (normalized.startsWith('INSERT INTO bar_order_payments')) {
      barOrderPayments.push(params);
      return [{ insertId: barOrderPayments.length }, []];
    }
    if (normalized.startsWith('INSERT INTO financial_transactions')) {
      financialTransactions.push(params);
      return [{ insertId: financialTransactions.length }, []];
    }
    if (normalized.startsWith('UPDATE bar_orders SET statut')) {
      order.statut = params[0];
      order.moyen_paiement = params[1];
      return [{ affectedRows: 1 }, []];
    }
    if (normalized.startsWith('UPDATE bar_transactions SET statut')) return [{ affectedRows: 2 }, []];
    throw new Error(`Unexpected SQL in Bar payment test: ${normalized}`);
  },
  async beginTransaction() {},
  async commit() {},
  async rollback() {},
  release() {},
};

pool.query = async (sql, params = []) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.startsWith('SHOW COLUMNS FROM bar_orders')) {
    return [[
      'statut', 'montant_total', 'nombre_personnes', 'moyen_paiement', 'observation',
      'created_by', 'cloture_at', 'hotel_reservation_id', 'room_id', 'room_guest_name', 'room_account_paid',
    ].map((Field) => ({ Field })), []];
  }
  if (normalized.startsWith('SHOW INDEX FROM bar_orders')) return [[{ Key_name: 'idx_bar_orders_hotel_room' }], []];
  if (normalized.startsWith('CREATE TABLE IF NOT EXISTS')) return [{ affectedRows: 0 }, []];
  return connection.query(sql, params);
};
pool.getConnection = async () => connection;

test.after(() => {
  pool.query = originalQuery;
  pool.getConnection = originalGetConnection;
});

test('one Bar payment creates a separate invoice and finance entry per mode', async () => {
  const result = await barOrderModel.processBarOrderPayment(17, [
    { moyen_paiement: 'ESPECES', montant: 75 },
    { moyen_paiement: 'TPE', montant: 50 },
  ]);

  assert.equal(result.statut, 'ENCAISSEE');
  assert.equal(result.moyen_paiement, 'MULTI');
  assert.deepEqual(invoices, [[75], [50]]);
  assert.deepEqual(invoiceItems.map((item) => [item[1], item[2]]), [
    ['Paiement commande Bar #17 - ESPECES', 75],
    ['Paiement commande Bar #17 - TPE', 50],
  ]);
  assert.deepEqual(payments, [
    [101, 75, 'ESPECES'],
    [102, 50, 'TPE'],
  ]);
  assert.deepEqual(barOrderPayments.map((item) => [item[0], item[2], item[3], item[4]]), [
    [17, 101, 75, 'ESPECES'],
    [17, 102, 50, 'TPE'],
  ]);
  assert.deepEqual(financialTransactions.map((transaction) => [transaction[0], transaction[1]]), [
    [75, 'ESPECES'],
    [50, 'TPE'],
  ]);
});
