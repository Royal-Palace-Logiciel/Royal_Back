const test = require('node:test');
const assert = require('node:assert/strict');
const restaurantModel = require('../models/restaurantModel');
const stock = require('../models/stockModel');
const {
  normalizeRestaurantOrderItems,
  isAccompanimentCategory,
  validateOfferedOrderItems,
} = require('../controllers/restaurantController');
const { getRestaurantOrderTotal } = restaurantModel;

test('accompaniment products are paid supplements by default and can be offered for free', () => {
  const [paid, offered] = normalizeRestaurantOrderItems([
    { product_id: '12', quantite: '1', prix_unitaire: '10000' },
    { product_id: '13', quantite: '2', prix_unitaire: '5000', offert: true },
  ]);

  assert.equal(paid.offert, false);
  assert.equal(paid.prix_unitaire, 10000);
  assert.equal(offered.offert, true);
  assert.equal(offered.prix_unitaire, 0);
  assert.equal(getRestaurantOrderTotal({ montant_total: 0 }, [paid, offered]), 10000);
});

test('only the accompaniment category can be offered', () => {
  assert.equal(isAccompanimentCategory('Accompagnement'), true);
  assert.equal(isAccompanimentCategory('Accompagnements'), true);
  assert.equal(isAccompanimentCategory('Accompagnements inclus'), false);
  assert.throws(
    () => validateOfferedOrderItems([{ product_id: 3, offert: true }], [{ id: 3, category_name: 'Plats' }]),
    /Seuls les plats de la catégorie Accompagnements/
  );
  assert.doesNotThrow(
    () => validateOfferedOrderItems([{ product_id: 3, offert: true }], [{ id: 3, category_name: 'Accompagnements' }])
  );
});

test('offering an item does not remove its quantity from the order', () => {
  const [offered] = normalizeRestaurantOrderItems([
    { product_id: 14, quantite: 2, prix_unitaire: 4000, offert: true },
  ]);

  assert.equal(offered.quantite, 2);
  assert.equal(offered.prix_unitaire, 0);
});

test('offered accompaniment still consumes its recipe ingredients', async () => {
  const originalRecordMovement = stock.recordMovement;
  const movements = [];
  stock.recordMovement = async (movement) => movements.push(movement);
  const connection = {
    async query(sql, params) {
      assert.match(sql, /FROM recipes r/);
      assert.deepEqual(params, [14, 14]);
      return [[{
        ingredient_id: 91,
        ingredient_nom: 'Pommes de terre',
        quantite: 250,
        recette_unite: 'G',
        stock_unite: 'KG',
      }], []];
    },
  };

  try {
    await restaurantModel.consumeRestaurantRecipeIngredients(connection, {
      orderId: 55,
      locationId: 2,
      items: [{ product_id: 14, quantite: 2, prix_unitaire: 0, offert: true }],
    });
  } finally {
    stock.recordMovement = originalRecordMovement;
  }

  assert.equal(movements.length, 1);
  assert.equal(movements[0].productId, 91);
  assert.equal(movements[0].quantite, 0.5);
  assert.equal(movements[0].type, 'SORTIE');
});

test('editing an order restores previous recipe stock movements before recalculation', async () => {
  const originalRecordMovement = stock.recordMovement;
  const restored = [];
  let adjustedIds;
  stock.recordMovement = async (movement) => restored.push(movement);
  const connection = {
    async query(sql) {
      if (sql.includes('FROM stock_movements')) {
        assert.match(sql, /'RESTAURANT_RECIPE'/);
        return [[{ id: 8, product_id: 91, location_id: 2, quantite: 0.5 }], []];
      }
      if (sql.includes('UPDATE stock_movements SET source_module')) {
        adjustedIds = [8];
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL in order stock restoration test: ${sql}`);
    },
  };

  try {
    await restaurantModel.restoreRestaurantOrderStock(connection, 55);
  } finally {
    stock.recordMovement = originalRecordMovement;
  }

  assert.equal(restored.length, 1);
  assert.equal(restored[0].type, 'ENTREE');
  assert.equal(restored[0].productId, 91);
  assert.equal(restored[0].quantite, 0.5);
  assert.deepEqual(adjustedIds, [8]);
});
