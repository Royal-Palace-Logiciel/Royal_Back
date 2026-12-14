const test = require('node:test');
const assert = require('node:assert/strict');

const router = require('../routes/hebergementRoutes');

function authorize(method, path, role) {
  const layer = router.stack.find(
    (item) => item.route?.path === path && item.route.methods[method],
  );
  assert.ok(layer, `Expected ${method.toUpperCase()} ${path} route`);

  const guards = layer.route.stack.slice(0, -1).map((item) => item.handle);
  assert.ok(guards.length, `Expected an authorization guard on ${method.toUpperCase()} ${path}`);

  let nextCalled = false;
  for (const guard of guards) {
    guard({ user: { role } }, {}, () => {
      nextCalled = true;
    });
  }
  return nextCalled;
}

test('Hotel reservation and check-in operations are restricted to hotel service roles', () => {
  assert.equal(authorize('post', '/reservations', 'receptioniste'), true);
  assert.throws(() => authorize('post', '/reservations', 'stock_manager'), { status: 403 });
  assert.equal(authorize('post', '/stays/check-in/:reservationId', 'receptioniste'), true);
  assert.throws(() => authorize('post', '/stays/check-in/:reservationId', 'caissier'), { status: 403 });
});

test('Hotel payments require a cashier role', () => {
  assert.equal(authorize('post', '/reservations/:id/payments', 'caissier'), true);
  assert.throws(() => authorize('post', '/reservations/:id/payments', 'housekeeping'), { status: 403 });
});

test('Hotel housekeeping and stock operations use their assigned roles', () => {
  assert.equal(authorize('put', '/housekeeping/:id/status', 'housekeeping'), true);
  assert.throws(() => authorize('put', '/housekeeping/:id/status', 'receptioniste'), { status: 403 });
  assert.equal(authorize('post', '/stock', 'stock_manager'), true);
  assert.throws(() => authorize('post', '/stock', 'housekeeping'), { status: 403 });
});

test('Housekeeping staff can read room and maintenance data required for their work', () => {
  assert.equal(authorize('get', '/rooms', 'housekeeping'), true);
  assert.equal(authorize('get', '/room-maintenance', 'housekeeping'), true);
  assert.equal(authorize('get', '/housekeeping', 'housekeeping'), true);
});
