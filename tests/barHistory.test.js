const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/db');
const { listBarHistory } = require('../models/barOrder.model');

const originalQuery = pool.query;
let capturedHistoryQuery = '';

pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.startsWith('CREATE TABLE IF NOT EXISTS')) return [{ affectedRows: 0 }, []];
  if (normalized.startsWith('SHOW COLUMNS FROM bar_orders')) {
    return [[
      'statut', 'montant_total', 'nombre_personnes', 'moyen_paiement', 'observation',
      'created_by', 'cloture_at', 'hotel_reservation_id', 'room_id', 'room_guest_name', 'room_account_paid',
    ].map((Field) => ({ Field })), []];
  }
  if (normalized.startsWith('SHOW INDEX FROM bar_orders')) return [[{ Key_name: 'idx_bar_orders_hotel_room' }], []];
  if (normalized.startsWith('SELECT * FROM bar_orders WHERE')) {
    capturedHistoryQuery = normalized;
    return [[{
      id: 27,
      client_name: 'Client test',
      table_id: 3,
      nombre_personnes: 2,
      moyen_paiement: 'MULTI',
      statut: 'ENCAISSEE',
      montant_total: '50000.00',
      created_at: '2026-12-16 10:00:00',
      cloture_at: null,
    }], []];
  }
  if (normalized.startsWith('SELECT * FROM bar_order_items')) {
    return [[{ id: 1, order_id: 27, nom: 'Cocktail', quantite: 1, prix: 50000 }], []];
  }
  if (normalized.startsWith('SELECT * FROM bar_order_payments')) {
    return [[{ bar_order_id: 27, payment_id: 31, invoice_id: 41, montant: 50000, moyen_paiement: 'ESPECES', created_at: '2026-12-16 10:05:00' }], []];
  }
  throw new Error(`Unexpected SQL in Bar history test: ${normalized}`);
};

test.after(() => {
  pool.query = originalQuery;
});

test('Bar history includes paid orders before cash-register closure', async () => {
  const history = await listBarHistory();

  assert.match(capturedHistoryQuery, /statut IN \('ENCAISSEE', 'CLOTUREE'\)/);
  assert.equal(history.length, 1);
  assert.equal(history[0].statut, 'ENCAISSEE');
  assert.equal(history[0].paiements[0].invoice_id, 41);
});
