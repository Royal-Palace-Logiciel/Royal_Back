const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const finance = require('../models/financeModel');

const originalQuery = db.pool.query;

db.pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.startsWith('SELECT source_module AS module')) {
    return [[{ module: 'RESTAURANT', montant: 412000 }], []];
  }
  if (normalized.includes("WHERE UPPER(module) = 'RESTAURANT'")) {
    return [[{ type_flux: 'SORTIE', montant: 50000 }], []];
  }
  if (normalized.startsWith('SELECT UPPER(module) AS module, type_flux')) {
    assert.doesNotMatch(normalized, /HEBERGEMENT-STOCK-ADD/);
    return [[
      { module: 'HOTEL', type_flux: 'SORTIE', montant: 20000 },
      { module: 'HEBERGEMENT', type_flux: 'ENTREE', montant: 0 },
    ], []];
  }
  if (normalized.includes('FROM minibar_consumptions mc')) return [[{ montant: 0 }], []];
  if (normalized.includes('FROM reservations r')) return [[{ montant: 0 }], []];
  if (normalized === "SHOW TABLES LIKE 'bar_orders'") return [[], []];
  if (normalized.includes("WHERE UPPER(module) = 'BAR'")) {
    assert.doesNotMatch(normalized, /BAR-ORDER-%-STOCK/);
    return [[
      { type_flux: 'ENTREE', montant: 100000 },
      { type_flux: 'SORTIE', montant: 15000 },
    ], []];
  }
  if (normalized.includes("WHERE UPPER(module) = 'SPA'")) {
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
