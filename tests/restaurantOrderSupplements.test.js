const test = require('node:test');
const assert = require('node:assert/strict');
const restaurantModel = require('../models/restaurantModel');
const stock = require('../models/stockModel');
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
    { stock_product_id: '31', quantite: '1', prix_unitaire: '3000' },
    { stock_product_id: '32', quantite: '2', prix_unitaire: '1000' },
  ]);
  const total = getRestaurantOrderTotal(
    {
      montant_total: 0,
      supplements: [
        { quantite: 1, prix_unitaire: 3000 },
        { quantite: 2, prix_unitaire: 1000 },
      ],
    },
    [{ quantite: 2, prix_unitaire: 10000 }]
  );

  assert.deepEqual(supplements, [
    { stock_product_id: 31, quantite: 1 },
    { stock_product_id: 32, quantite: 2 },
  ]);
  assert.equal(total, 25000);
});

test('order-level supplements require a stock reference and a positive integer quantity', () => {
  assert.throws(() => normalizeRestaurantOrderSupplements([{ nom: 'Sauce', quantite: 1, prix_unitaire: 1000 }]), /article de stock/i);
  assert.throws(() => normalizeRestaurantOrderSupplements([{ stock_product_id: 12, quantite: 1.5, prix_unitaire: 1000 }]), /quantité entière/i);
  assert.throws(() => normalizeRestaurantOrderSupplements([{ stock_product_id: 12, quantite: 0 }]), /quantité entière/i);
});

test('accompaniments and order supplements consume the same dedicated stock', async () => {
  const originalRecordMovement = stock.recordMovement;
  const inventory = new Map([[55, 5]]);
  const movements = [];
  const savedSupplementParams = [];
  let supplementsTotal = 0;
  stock.recordMovement = async (movement) => {
    movements.push(movement);
    const updated = inventory.get(movement.productId) - movement.quantite;
    if (updated < 0) throw new Error(`Stock insuffisant : ${inventory.get(movement.productId)} disponible`);
    inventory.set(movement.productId, updated);
  };
  const connection = {
    async query(sql, params) {
      if (sql.includes('FROM restaurant_product_accompaniments')) {
        return [[{ stock_product_id: 55, nom: 'Frites', quantite_par_plat: 1, stock_product_nom: 'Frites' }], []];
      }
      if (sql.includes('FROM products')) return [[{ id: 55, nom: 'Frites', prix_vente: 3000 }], []];
      if (sql.includes('INSERT INTO restaurant_order_supplements')) {
        savedSupplementParams.push(params);
        return [{ insertId: 1 }, []];
      }
      throw new Error(`Unexpected SQL in shared stock test: ${sql}`);
    },
  };

  try {
    supplementsTotal = await restaurantModel.consumeRestaurantExtraStock(connection, {
      orderId: 41,
      items: [{ product_id: 12, quantite: 2 }],
      supplements: [{ stock_product_id: 55, quantite: 2 }],
      locationId: 2,
    });
  } finally {
    stock.recordMovement = originalRecordMovement;
  }

  assert.equal(inventory.get(55), 1);
  assert.equal(supplementsTotal, 6000);
  assert.deepEqual(savedSupplementParams[0], [41, 55, 'Frites', 2, 3000]);
  assert.deepEqual(movements.map(({ productId, quantite }) => [productId, quantite]), [[55, 2], [55, 2]]);
});

test('shared stock rejects a supplement when included accompaniments exhaust availability', async () => {
  const originalRecordMovement = stock.recordMovement;
  const inventory = new Map([[55, 1]]);
  stock.recordMovement = async (movement) => {
    const updated = inventory.get(movement.productId) - movement.quantite;
    if (updated < 0) throw new Error(`Stock insuffisant : ${inventory.get(movement.productId)} disponible`);
    inventory.set(movement.productId, updated);
  };
  const connection = {
    async query(sql) {
      if (sql.includes('FROM restaurant_product_accompaniments')) {
        return [[{ stock_product_id: 55, nom: 'Frites', quantite_par_plat: 1, stock_product_nom: 'Frites' }], []];
      }
      if (sql.includes('FROM products')) return [[{ id: 55, nom: 'Frites', prix_vente: 3000 }], []];
      if (sql.includes('INSERT INTO restaurant_order_supplements')) return [{ insertId: 1 }, []];
      throw new Error(`Unexpected SQL in insufficient stock test: ${sql}`);
    },
  };

  try {
    await assert.rejects(
      restaurantModel.consumeRestaurantExtraStock(connection, {
        orderId: 42,
        items: [{ product_id: 12, quantite: 1 }],
        supplements: [{ stock_product_id: 55, quantite: 1 }],
        locationId: 2,
      }),
      /Stock insuffisant pour le supplément « Frites »/
    );
  } finally {
    stock.recordMovement = originalRecordMovement;
  }
});

