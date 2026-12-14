const test = require('node:test');
const assert = require('node:assert/strict');

const { requireRole } = require('../middlewares/auth');
const restaurantRouter = require('../routes/restaurantRoutes');
const barRouter = require('../routes/barRoutes');
const spaRouter = require('../routes/spaRoutes');

function invoke(roles, role) {
  let called = false;
  const middleware = requireRole(...roles);
  middleware({ user: { role } }, {}, () => { called = true; });
  return called;
}

function authorizeRoute(router, method, path, role) {
  const layer = router.stack.find(
    (item) => item.route?.path === path && item.route.methods[method],
  );
  assert.ok(layer, `Expected ${method.toUpperCase()} ${path} route`);

  const guards = layer.route.stack.slice(0, -1).map((item) => item.handle);
  assert.ok(guards.length, `Expected an authorization guard on ${method.toUpperCase()} ${path}`);

  let nextCalled = false;
  for (const guard of guards) {
    guard({ user: { role } }, {}, () => { nextCalled = true; });
  }
  return nextCalled;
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

test('restaurant order and payment routes enforce their role groups', () => {
  assert.equal(authorizeRoute(restaurantRouter, 'post', '/orders', 'receptioniste'), true);
  assert.throws(() => authorizeRoute(restaurantRouter, 'post', '/orders', 'stock_manager'), { status: 403 });
  assert.equal(authorizeRoute(restaurantRouter, 'post', '/payments', 'caisse'), true);
  assert.throws(() => authorizeRoute(restaurantRouter, 'post', '/payments', 'receptioniste'), { status: 403 });
});

test('bar order staff cannot access cashier transactions', () => {
  assert.equal(authorizeRoute(barRouter, 'post', '/orders', 'barman'), true);
  assert.equal(authorizeRoute(barRouter, 'post', '/orders/:id/payments', 'caisse'), true);
  assert.throws(() => authorizeRoute(barRouter, 'post', '/orders/:id/payments', 'barman'), { status: 403 });
  assert.throws(() => authorizeRoute(barRouter, 'post', '/transactions', 'barman'), { status: 403 });
  assert.equal(authorizeRoute(barRouter, 'post', '/transactions', 'caissier'), true);
});

test('SPA staff can register sales, but only cashier roles can close the caisse', () => {
  assert.equal(authorizeRoute(spaRouter, 'post', '/ventes', 'receptioniste'), true);
  assert.throws(() => authorizeRoute(spaRouter, 'post', '/caisse/close', 'receptioniste'), { status: 403 });
  assert.equal(authorizeRoute(spaRouter, 'post', '/caisse/close', 'caisse'), true);
});

test('stock management is denied to a cashier without stock responsibility', () => {
  assert.throws(
    () => invoke(['admin', 'manager', 'stock_manager'], 'caisse'),
    (error) => error.status === 403,
  );
});
