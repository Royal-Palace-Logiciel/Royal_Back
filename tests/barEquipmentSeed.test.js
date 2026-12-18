const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');

const originalWithTransaction = db.withTransaction;
let queryHandler;
db.withTransaction = (callback) => callback({
  query: (...args) => queryHandler(...args),
});
const SeedBarEquipments = require('../Database/seedBarEquipments');

test.after(() => {
  db.withTransaction = originalWithTransaction;
});

test('bar equipment seed migrates the legacy blender stock row with its quantity', async () => {
  const statements = [];
  queryHandler = async (sql, params) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    statements.push({ sql: normalized, params });

    if (normalized.startsWith('SELECT id FROM bar_equipments')) return [[], []];
    if (normalized.startsWith('SELECT id FROM products')) return [[{ id: 25 }], []];
    if (normalized.startsWith('SELECT s.id AS stock_id')) return [[{ stock_id: 91, quantite: 2 }], []];
    if (normalized.startsWith('INSERT INTO bar_equipments')) return [{ insertId: 7 }, []];
    if (normalized.startsWith('DELETE FROM stocks')) return [{ affectedRows: 1 }, []];
    throw new Error(`Unexpected SQL in bar equipment seed test: ${normalized}`);
  };

  const result = await new SeedBarEquipments().run();

  assert.deepEqual(result, { equipmentsCreated: 1, equipmentsSkipped: 0, stockRowsMigrated: 1 });
  assert.deepEqual(statements.find(({ sql }) => sql.startsWith('INSERT INTO bar_equipments')).params, [
    'Blender',
    'Appareils de bar',
    'Blender utilisé pour la préparation des boissons.',
    2,
    'EN_SERVICE',
  ]);
  assert.deepEqual(statements.find(({ sql }) => sql.startsWith('DELETE FROM stocks')).params, [91]);
});

test('bar equipment seed defines the blender as a separate equipment record', () => {
  const equipments = new SeedBarEquipments().getEquipments();
  assert.deepEqual(equipments.map(({ nom, categorie, quantite }) => [nom, categorie, quantite]), [
    ['Blender', 'Appareils de bar', 1],
  ]);
});
