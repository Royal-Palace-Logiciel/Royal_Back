const test = require('node:test');
const assert = require('node:assert/strict');

const { requireRole } = require('../middlewares/auth');

function invoke(roles, role) {
  let called = false;
  const middleware = requireRole(...roles);
  middleware({ user: { role } }, {}, () => { called = true; });
  return called;
}

test('cashier roles can perform a cashier operation', () => {
  assert.equal(invoke(['admin', 'manager', 'caisse', 'caissier'], 'caisse'), true);
  assert.equal(invoke(['admin', 'manager', 'caisse', 'caissier'], 'caissier'), true);
});

test('reception cannot close a cashier session', () => {
  assert.throws(
    () => invoke(['admin', 'manager', 'caisse', 'caissier'], 'receptioniste'),
    (error) => error.status === 403,
  );
});

test('stock management is denied to a cashier without stock responsibility', () => {
  assert.throws(
    () => invoke(['admin', 'manager', 'stock_manager'], 'caisse'),
    (error) => error.status === 403,
  );
});
