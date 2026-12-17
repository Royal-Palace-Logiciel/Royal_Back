const test = require('node:test');
const assert = require('node:assert/strict');
const restaurantModel = require('../models/restaurantModel');
const { normalizeRestaurantOrderItems, normalizeRestaurantOrderSupplements } = require('../controllers/restaurantController');
const { getRestaurantOrderTotal } = restaurantModel;

test('restaurant order items do not accept supplements attached to individual dishes', () => {
  const [item] = normalizeRestaurantOrderItems([{ product_id: '12', quantite: '2', prix_unitaire: '10000' }]);

  assert.deepEqual(item, {
    product_id: 12,
    quantite: 2,
    prix_unitaire: 10000,
  });
  assert.throws(() => normalizeRestaurantOrderItems([{
    product_id: 12,
    quantite: 1,
    prix_unitaire: 10000,
    supplements: [{ option_id: 7, quantite: 1 }],
  }]), /niveau de la commande/i);
});

test('order-level supplements validate and calculate independently of dish quantities', () => {
  const supplements = normalizeRestaurantOrderSupplements([
    { nom: ' Pommes frites ', quantite: '1', prix_unitaire: '3000' },
    { nom: 'Sauce', quantite: '2', prix_unitaire: '1000' },
  ]);
  const total = getRestaurantOrderTotal(
    { montant_total: 0, supplements },
    [{ quantite: 2, prix_unitaire: 10000 }]
  );

  assert.deepEqual(supplements, [
    { nom: 'Pommes frites', quantite: 1, prix_unitaire: 3000 },
    { nom: 'Sauce', quantite: 2, prix_unitaire: 1000 },
  ]);
  assert.equal(total, 25000);
});

test('order-level supplements reject empty labels, fractional quantities, and invalid prices', () => {
  assert.throws(() => normalizeRestaurantOrderSupplements([{ nom: '', quantite: 1, prix_unitaire: 1000 }]), /libellé/i);
  assert.throws(() => normalizeRestaurantOrderSupplements([{ nom: 'Sauce', quantite: 1.5, prix_unitaire: 1000 }]), /quantité entière/i);
  assert.throws(() => normalizeRestaurantOrderSupplements([{ nom: 'Sauce', quantite: 1, prix_unitaire: 0 }]), /prix positif/i);
});

