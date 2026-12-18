const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const finance = require('../models/financeModel');

const originalQuery = db.pool.query;
let barOrdersTablePresent = false;

db.pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.includes("WHERE UPPER(module) = 'RESTAURANT'")) {
    assert.match(normalized, /moyen_paiement.*CREDIT.*GRATUIT/);
    return [[
      { type_flux: 'ENTREE', montant: 412000 },
      { type_flux: 'SORTIE', montant: 50000 },
    ], []];
  }
  if (normalized.startsWith('SELECT UPPER(module) AS module, type_flux')) {
    assert.match(normalized, /moyen_paiement.*CREDIT.*GRATUIT/);
    return [[
      { module: 'HOTEL', type_flux: 'SORTIE', montant: 20000 },
      { module: 'HEBERGEMENT', type_flux: 'ENTREE', montant: 0 },
    ], []];
  }
  if (normalized.includes('FROM orders o')) {
    assert.match(normalized, /p\.moyen_paiement/);
    assert.match(normalized, /NOT EXISTS/);
    return [[{ montant: 0 }], []];
  }
  if (normalized.includes('FROM reservations r')) {
    assert.match(normalized, /SUM\(r\.montant_encaisse\)/);
    return [[{ montant: 0 }], []];
  }
  if (normalized === "SHOW TABLES LIKE 'bar_orders'") {
    return [barOrdersTablePresent ? [{ table_name: 'bar_orders' }] : [], []];
  }
  if (normalized.includes('FROM bar_orders bo')) {
    assert.match(normalized, /-INVOICE-%/);
    assert.match(normalized, /moyen_paiement/);
    return [[{ montant: 0 }], []];
  }
  if (normalized.includes("WHERE UPPER(module) = 'BAR'")) {
    assert.match(normalized, /moyen_paiement.*CREDIT.*GRATUIT/);
    return [[
      { type_flux: 'ENTREE', montant: 100000 },
      { type_flux: 'SORTIE', montant: 15000 },
    ], []];
  }
  if (normalized.includes("WHERE UPPER(module) = 'SPA'")) {
    assert.match(normalized, /OFFERT/);
    return [[{ type_flux: 'SORTIE', montant: 5000 }], []];
  }
  if (normalized.startsWith('SELECT sl.nom AS module')) {
    return [[
      { module: 'Restaurant', montant: 6814740 },
      { module: 'Hôtel', montant: 300000 },
    ], []];
  }
  if (normalized === "SHOW TABLES LIKE 'hebergement_stock'") {
    return [[{ table_name: 'hebergement_stock' }], []];
  }
  if (normalized === "SHOW TABLES LIKE 'hebergement_products'") {
    return [[{ table_name: 'hebergement_products' }], []];
  }
  if (normalized.includes('FROM hebergement_stock hs')) return [[{ montant: 5000 }], []];
  throw new Error(`Unexpected SQL in financial summary test: ${normalized}`);
};

test.after(() => {
  db.pool.query = originalQuery;
});

test('financial summary keeps inventory valuation separate from recorded expenses', async () => {
  const summary = await finance.financialSummary();
  const restaurant = summary.modules.find((module) => module.module === 'restaurant');

  assert.equal(summary.totalEntrees, 512000);
  assert.equal(summary.totalSorties, 90000);
  assert.equal(summary.beneficeNet, 422000);
  assert.equal(summary.totalDepenses, 90000);
  assert.equal(summary.totalValeurStock, 7119740);
  assert.equal(restaurant.sorties, 50000);
  assert.equal(restaurant.valeurStock, 6814740);
  assert.equal(restaurant.solde, 362000);
});

test('financial summary avoids recounting Bar orders linked to invoice transactions', async () => {
  barOrdersTablePresent = true;
  try {
    const summary = await finance.financialSummary();
    assert.equal(summary.totalEntrees, 512000);
  } finally {
    barOrdersTablePresent = false;
  }
});
