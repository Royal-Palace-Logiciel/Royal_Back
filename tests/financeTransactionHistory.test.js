const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/db');
const finance = require('../models/financeModel');

const originalQuery = pool.query;

test.after(() => {
  pool.query = originalQuery;
});

test('hotel finance history keeps transactions whose reservation details are unavailable', async () => {
  const orphanTransaction = {
    id: 42,
    module: 'HOTEL',
    type_flux: 'ENTREE',
    montant: 125000,
    ref_flux_global: 'HOTEL-RESERVATION-99999',
  };
  pool.query = async (sql, values) => {
    assert.match(sql, /LEFT JOIN reservations r/);
    assert.match(sql, /WHERE `module` = \?/);
    assert.doesNotMatch(sql, /r\.id IS NOT NULL/);
    assert.deepEqual(values, ['HOTEL', 100, 0]);
    return [[orphanTransaction], []];
  };

  const rows = await finance.findFinancialTransactionsWithDetails({
    whereSql: 'WHERE `module` = ?',
    whereValues: ['HOTEL'],
    orderBy: '`created_at` DESC',
    limit: 100,
    offset: 0,
  });

  assert.deepEqual(rows, [orphanTransaction]);
});
