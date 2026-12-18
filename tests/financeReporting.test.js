const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const reporting = require('../models/financeReportingModel');

const originalQuery = db.pool.query;
let hasPaymentDateColumn = true;
db.pool.query = async (sql) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.includes(' AS period_start')) {
    const groupBy = normalized.slice(normalized.lastIndexOf('GROUP BY'));
    assert.match(groupBy, /DATE_FORMAT\(/);
  }
  if (normalized.startsWith('SELECT UPPER(module) AS module, type_flux')) {
    assert.match(normalized, /'RESTAURANT'.*'HEBERGEMENT'.*'HOTEL'.*'BAR'.*'SPA'/);
    assert.match(normalized, /CREDIT.*GRATUIT.*OFFERT/);
    if (normalized.includes('period_start')) {
      return [[
        { module: 'RESTAURANT', type_flux: 'ENTREE', period_start: '2026-01-01', period_end: '2026-01-01', montant: 5000 },
        { module: 'BAR', type_flux: 'SORTIE', period_start: '2026-01-01', period_end: '2026-01-01', montant: 2000 },
      ], []];
    }
    return [[
      { module: 'RESTAURANT', type_flux: 'ENTREE', annee: 2026, mois: 1, montant: 5000 },
      { module: 'BAR', type_flux: 'SORTIE', annee: 2026, mois: 1, montant: 2000 },
      { module: 'HOTEL', type_flux: 'ENTREE', annee: 2026, mois: 1, montant: 700 },
    ], []];
  }
  if (normalized === 'SHOW COLUMNS FROM payments') {
    return [hasPaymentDateColumn ? [{ Field: 'date_paiement' }] : [{ Field: 'montant' }], []];
  }
  if (normalized.includes('FROM orders o')) {
    assert.match(normalized, /p\.moyen_paiement.*CREDIT.*GRATUIT/);
    assert.match(normalized, /NOT EXISTS/);
    if (hasPaymentDateColumn) assert.match(normalized, /p\.date_paiement/);
    else {
      assert.doesNotMatch(normalized, /p\.date_paiement/);
      assert.match(normalized, /o\.created_at/);
    }
    if (normalized.includes('period_start')) {
      return [[{ period_start: '2026-01-01', period_end: '2026-01-01', montant: 400 }], []];
    }
    return [[{ annee: 2026, mois: 1, montant: 400 }], []];
  }
  if (normalized.includes('FROM reservations r')) {
    assert.match(normalized, /SUM\(r\.montant_encaisse\)/);
    if (normalized.includes('period_start')) {
      return [[{ period_start: '2026-01-01', period_end: '2026-01-01', montant: 300 }], []];
    }
    return [[{ annee: 2026, mois: 1, montant: 300 }], []];
  }
  if (normalized === "SHOW TABLES LIKE 'bar_orders'") return [[], []];
  if (normalized.includes('stock_movements')) {
    throw new Error('Stock consumption must not be reported as a cash expense.');
  }
  throw new Error(`Unexpected SQL in financial reporting test: ${normalized}`);
};

test.after(() => {
  db.pool.query = originalQuery;
});

test('monthly report uses collected revenue and recorded outflows only', async () => {
  const rows = await reporting.monthlyDepartmentBreakdown({ year: 2026 });
  const restaurant = rows.find((row) => row.department === 'restaurant');
  const bar = rows.find((row) => row.department === 'bar');
  const hotel = rows.find((row) => row.department === 'hotel');

  assert.equal(restaurant.ca, 5400);
  assert.equal(bar.charges, 2000);
  assert.equal(hotel.ca, 1000);
});

test('daily report applies the same cash-based calculation as monthly report', async () => {
  const rows = await reporting.periodDepartmentBreakdown({
    period: 'daily',
    startDate: '2026-01-01',
    endDate: '2026-01-01',
  });
  const restaurant = rows.find((row) => row.department === 'restaurant');
  const bar = rows.find((row) => row.department === 'bar');

  assert.equal(restaurant.ca, 5400);
  assert.equal(bar.charges, 2000);
});

test('period report falls back to order date when payment date column is unavailable', async () => {
  hasPaymentDateColumn = false;
  try {
    const rows = await reporting.periodDepartmentBreakdown({
      period: 'weekly',
      startDate: '2026-12-14',
      endDate: '2026-12-20',
    });

    assert.ok(rows.some((row) => row.department === 'restaurant'));
  } finally {
    hasPaymentDateColumn = true;
  }
});
