const test = require('node:test');
const assert = require('node:assert/strict');
const SeedInventoryMaterials = require('../Database/seedInventoryMaterials');

test('inventory material seed contains 107 items and excludes durable bar equipment', () => {
  const groups = new SeedInventoryMaterials().getGroups();
  const items = groups.flatMap((group) => group.items.map(([name, quantity]) => ({
    group: group.code,
    name,
    quantity,
  })));

  assert.equal(items.length, 107);
  assert.deepEqual(groups.map(({ code, items: groupItems }) => [code, groupItems.length]), [
    ['DIV', 3],
    ['BAR', 24],
    ['CAF', 23],
    ['SRV', 20],
    ['CUIS', 37],
  ]);
  assert.equal(items.find(({ name }) => name === 'Tasse').quantity, 102);
  assert.equal(items.find(({ name }) => name === 'Bocal à breffe').quantity, 2);
  assert.equal(items.find(({ name }) => name === 'Tumbler long').quantity, 223);
  assert.equal(items.find(({ name }) => name === 'Cuillère à café').quantity, 119);
  assert.equal(items.some(({ name }) => name === 'Blender'), false);
});

test('inventory material groups use designated locations and source modules', () => {
  const groups = new SeedInventoryMaterials().getGroups();
  assert.deepEqual(groups.map(({ code, location, sourceModule }) => [code, location, sourceModule]), [
    ['DIV', 'Salle de conférence', 'HOTEL'],
    ['BAR', 'Bar & Lounge', 'BAR'],
    ['CAF', 'Restaurant', 'RESTAURANT'],
    ['SRV', 'Restaurant', 'RESTAURANT'],
    ['CUIS', 'Restaurant', 'RESTAURANT'],
  ]);
});
