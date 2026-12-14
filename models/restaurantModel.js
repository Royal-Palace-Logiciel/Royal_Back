// models/restaurantModel.js
const { pool, withTransaction } = require('../config/db');
const { createCrudModel } = require('./crudFactory');
const stock = require('./stockModel');
const ApiError = require('../utils/ApiError');

let restaurantSchemaReady;

// Older installations used the generic orders/payments tables before the
// restaurant columns were introduced. Make the restaurant API self-healing so
// order creation/payment does not fail with "unknown column" errors.
async function ensureRestaurantSchema() {
  if (!restaurantSchemaReady) {
    restaurantSchemaReady = (async () => {
      const [orderColumns] = await pool.query('SHOW COLUMNS FROM orders');
      if (!orderColumns.some((column) => column.Field === 'table_id')) {
        await pool.query('ALTER TABLE orders ADD COLUMN table_id BIGINT UNSIGNED NULL AFTER client_id');
      }

      if (!orderColumns.some((column) => column.Field === 'cloturee')) {
        await pool.query('ALTER TABLE orders ADD COLUMN cloturee TINYINT(1) NOT NULL DEFAULT 0 AFTER statut');
      }
      if (!orderColumns.some((column) => column.Field === 'cloture_at')) {
        await pool.query('ALTER TABLE orders ADD COLUMN cloture_at DATETIME NULL AFTER cloturee');
      }

      const [paymentColumns] = await pool.query('SHOW COLUMNS FROM payments');
      if (!paymentColumns.some((column) => column.Field === 'order_id')) {
        await pool.query('ALTER TABLE payments ADD COLUMN order_id BIGINT UNSIGNED NULL AFTER id');
      }
      if (!paymentColumns.some((column) => column.Field === 'date_paiement')) {
        await pool.query('ALTER TABLE payments ADD COLUMN date_paiement DATETIME NULL AFTER moyen_paiement');
      }
      if (!paymentColumns.some((column) => column.Field === 'details')) {
        await pool.query('ALTER TABLE payments ADD COLUMN details TEXT NULL AFTER date_paiement');
      }

      const [ftColumns] = await pool.query('SHOW COLUMNS FROM financial_transactions');
      if (!ftColumns.some((column) => column.Field === 'cloturee')) {
        await pool.query('ALTER TABLE financial_transactions ADD COLUMN cloturee TINYINT(1) NOT NULL DEFAULT 0 AFTER statut_sync');
      }
      if (!ftColumns.some((column) => column.Field === 'cloture_at')) {
        await pool.query('ALTER TABLE financial_transactions ADD COLUMN cloture_at DATETIME NULL AFTER cloturee');
      }

      // Add notes column to orders for additional information
      if (!orderColumns.some((column) => column.Field === 'notes')) {
        await pool.query('ALTER TABLE orders ADD COLUMN notes TEXT NULL AFTER cloture_at');
      }
      if (!orderColumns.some((column) => column.Field === 'location_type')) {
        await pool.query('ALTER TABLE orders ADD COLUMN location_type VARCHAR(50) NULL AFTER notes');
      }
      if (!orderColumns.some((column) => column.Field === 'special_person_name')) {
        await pool.query('ALTER TABLE orders ADD COLUMN special_person_name VARCHAR(255) NULL AFTER location_type');
      }

      // Add cuisson column to order_items for cooking level customization
      const [orderItemColumns] = await pool.query('SHOW COLUMNS FROM order_items');
      if (!orderItemColumns.some((column) => column.Field === 'cuisson')) {
        await pool.query('ALTER TABLE order_items ADD COLUMN cuisson VARCHAR(50) NULL AFTER prix_unitaire');
      }

      const [recipeItemColumns] = await pool.query('SHOW COLUMNS FROM recipe_items');
      if (!recipeItemColumns.some((column) => column.Field === 'unite')) {
        await pool.query('ALTER TABLE recipe_items ADD COLUMN unite VARCHAR(20) NULL AFTER quantite');
        await pool.query(
          `UPDATE recipe_items ri JOIN products p ON p.id = ri.ingredient_id
           SET ri.unite = p.unite WHERE ri.unite IS NULL`
        );
      }
    })().catch((error) => {
      restaurantSchemaReady = undefined;
      throw error;
    });
  }
  return restaurantSchemaReady;
}

const TablesRestaurant = createCrudModel({
  table: 'tables_restaurant', pk: 'id',
  fields: ['numero', 'capacite', 'statut'],
  sortable: ['id', 'numero', 'statut'],
});

const tablesRestaurantFindAll = TablesRestaurant.findAll;
TablesRestaurant.findAll = async function(options) {
  const tableRows = Array.from({ length: 16 }, (_, index) => [index + 1, String(index + 1), 4, 'LIBRE']);
  await pool.query(
    'INSERT INTO tables_restaurant (id, numero, capacite, statut) VALUES ? ON DUPLICATE KEY UPDATE id = id',
    [tableRows]
  );
  return tablesRestaurantFindAll.call(this, options);
};

// `orders` est une table générique partagée entre modules (source_module)
const Orders = createCrudModel({
  table: 'orders', pk: 'id',
  fields: ['client_id', 'table_id', 'source_module', 'montant_total', 'statut', 'created_at', 'notes'],
  sortable: ['id', 'created_at', 'montant_total', 'statut'],
});

const ordersFindAll = Orders.findAll;
const ordersCount = Orders.count;
const ordersFindById = Orders.findById;
const ordersCreate = Orders.create;
const ordersUpdate = Orders.update;

function restaurantOrderScope(whereSql = '') {
  const trimmed = String(whereSql || '').trim();
  if (!trimmed) return "WHERE source_module = 'RESTAURANT'";
  if (trimmed.toUpperCase().startsWith('WHERE')) return `${trimmed} AND source_module = 'RESTAURANT'`;
  return `source_module = 'RESTAURANT' AND (${trimmed})`;
}

const OrderItems = createCrudModel({
  table: 'order_items', pk: 'id',
  fields: ['order_id', 'product_id', 'quantite', 'prix_unitaire', 'cuisson'],
  sortable: ['id'],
});

// Recipes/recipe_items removed — feature deprecated

const RestaurantCashiers = createCrudModel({
  table: 'restaurant_cashiers', pk: 'id',
  fields: ['nom', 'statut'],
  sortable: ['id', 'nom', 'statut'],
});

const RestaurantSessions = createCrudModel({
  table: 'restaurant_sessions', pk: 'id',
  fields: ['cashier_id', 'user_id', 'ouverture_at', 'fermeture_at', 'fond_initial', 'fond_final', 'ecart'],
  sortable: ['id', 'ouverture_at', 'fermeture_at'],
});

// --- Logique métier -------------------------------------------------------

// Crée une commande + ses lignes, calcule le montant_total automatiquement.
async function createOrderWithItems({ clientId, tableId, items, notes, locationType, specialPersonName }) {
  await ensureRestaurantSchema();
  await stock.ensureStockSchema();
  return withTransaction(async (conn) => {
    const [[restaurantLocation]] = await conn.query(
      "SELECT id FROM stock_locations WHERE LOWER(nom) LIKE '%restaurant%' ORDER BY id LIMIT 1"
    );
    if (!restaurantLocation) {
      throw ApiError.badRequest("Aucun emplacement de stock Restaurant n'est configuré.");
    }

    const montantTotal = items.reduce((sum, it) => sum + Number(it.quantite) * Number(it.prix_unitaire), 0);

    const [result] = await conn.query(
      `INSERT INTO orders (client_id, table_id, source_module, montant_total, statut, created_at, notes, location_type, special_person_name)
      VALUES (?, ?, 'RESTAURANT', ?, 'EN_ATTENTE', NOW(), ?, ?, ?)`,
      [clientId, tableId, montantTotal, notes || null, locationType || null, specialPersonName || null]
    );
    const orderId = result.insertId;

    for (const it of items) {
      const [recipeRows] = await conn.query(
        `SELECT ri.ingredient_id, ingredient.nom AS ingredient_nom, ri.quantite, COALESCE(ri.unite, ingredient.unite) AS recette_unite,
                ingredient.unite AS stock_unite
         FROM recipes r
         JOIN recipe_items ri ON ri.recipe_id = r.id
         JOIN products ingredient ON ingredient.id = ri.ingredient_id
         WHERE r.product_id = ? AND r.id = (SELECT MAX(id) FROM recipes WHERE product_id = ?)
         ORDER BY r.id DESC, ri.id`,
        [Number(it.product_id), Number(it.product_id)]
      );
      for (const ingredient of recipeRows) {
        const quantity = Number(ingredient.quantite) * Number(it.quantite);
        const stockQuantity = convertRecipeQuantity(quantity, ingredient.recette_unite, ingredient.stock_unite);
        try {
          await stock.recordMovement({
            conn,
            productId: Number(ingredient.ingredient_id),
            locationId: Number(restaurantLocation.id),
            type: 'SORTIE',
            quantite: stockQuantity,
            sourceModule: 'RESTAURANT_RECIPE',
            referenceId: orderId,
            motif: `Ingrédient utilisé pour la commande restaurant #${orderId}`,
            allowNegative: false,
          });
        } catch (error) {
          if (/^Stock insuffisant/i.test(error.message || '')) {
            const details = error.message.replace(/^Stock insuffisant\s*:?\s*/i, '');
            throw ApiError.badRequest(`Stock insuffisant pour l’ingrédient « ${ingredient.ingredient_nom} » : ${details}`);
          }
          throw error;
        }
      }
      await conn.query(
        `INSERT INTO order_items (order_id, product_id, quantite, prix_unitaire, cuisson) VALUES (?, ?, ?, ?, ?)`,
        [orderId, it.product_id, it.quantite, it.prix_unitaire, it.cuisson || null]
      );
    }
    const [order] = await conn.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    return order[0];
  });
}

function convertRecipeQuantity(quantity, recipeUnit, stockUnit) {
  const normalizeUnit = (unit) => String(unit || '').trim().toUpperCase().replace(/È|É|Ê/g, 'E');
  const recipe = normalizeUnit(recipeUnit);
  const stockUnitNormalized = normalizeUnit(stockUnit);
  const massInGrams = { G: 1, GR: 1, GRAMME: 1, GRAMMES: 1, KG: 1000, KILO: 1000, KILOGRAMME: 1000, KILOGRAMMES: 1000 };
  const volumeInMl = { ML: 1, MILLILITRE: 1, MILLILITRES: 1, CL: 10, CENTILITRE: 10, CENTILITRES: 10, L: 1000, LITRE: 1000, LITRES: 1000 };
  if (recipe === stockUnitNormalized) return quantity;
  if (massInGrams[recipe] && massInGrams[stockUnitNormalized]) {
    return quantity * massInGrams[recipe] / massInGrams[stockUnitNormalized];
  }
  if (volumeInMl[recipe] && volumeInMl[stockUnitNormalized]) {
    return quantity * volumeInMl[recipe] / volumeInMl[stockUnitNormalized];
  }
  throw ApiError.badRequest(`Unités incompatibles pour un ingrédient : ${recipeUnit} et ${stockUnit}`);
}

async function updateOrderWithItems({ orderId, clientId, tableId, items, notes, locationType, specialPersonName }) {
  await ensureRestaurantSchema();
  return withTransaction(async (conn) => {
    const montantTotal = items.reduce((sum, item) => sum + Number(item.quantite) * Number(item.prix_unitaire), 0);
    const [existingRows] = await conn.query('SELECT id FROM orders WHERE id = ? LIMIT 1', [orderId]);
    if (!existingRows[0]) return null;

    await conn.query(
      `UPDATE orders
       SET client_id = ?, table_id = ?, montant_total = ?, notes = ?, location_type = ?, special_person_name = ?
       WHERE id = ?`,
      [clientId || null, tableId || null, montantTotal, notes || null, locationType || null, specialPersonName || null, orderId]
    );
    await conn.query('DELETE FROM order_items WHERE order_id = ?', [orderId]);
    for (const item of items) {
      await conn.query(
        `INSERT INTO order_items (order_id, product_id, quantite, prix_unitaire, cuisson) VALUES (?, ?, ?, ?, ?)`,
        [orderId, item.product_id, item.quantite, item.prix_unitaire, item.cuisson || null]
      );
    }

    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    const [orderItems] = await conn.query(
      `SELECT oi.*, p.nom AS product_nom FROM order_items oi
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [orderId]
    );
    return { ...orders[0], items: orderItems };
  });
}

function getRestaurantOrderTotal(order, items) {
  const storedTotal = Number(order.montant_total || 0);
  if (Number.isFinite(storedTotal) && storedTotal > 0) return storedTotal;
  return items.reduce(
    (sum, item) => sum + Number(item.quantite || 0) * Number(item.prix_unitaire || 0),
    0
  );
}

async function orderWithItems(orderId) {
  await ensureRestaurantSchema();
  const [orderRows] = await pool.query(
    `SELECT o.*, t.numero AS table_numero
     FROM orders o
     LEFT JOIN tables_restaurant t ON t.id = o.table_id
     WHERE o.id = ?`,
    [orderId]
  );
  if (!orderRows[0]) return null;
  const [items] = await pool.query(
    `SELECT oi.*, p.nom AS product_nom FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ?`,
    [orderId]
  );
  const orderTotal = getRestaurantOrderTotal(orderRows[0], items);
  const [payments] = await pool.query(
    'SELECT id, invoice_id, montant, moyen_paiement, details FROM payments WHERE order_id = ? ORDER BY date_paiement, id',
    [orderId]
  );
  const paymentModes = payments.flatMap((payment) => {
    const details = payment.details
      ? (typeof payment.details === 'string' ? JSON.parse(payment.details) : payment.details)
      : null;
    if (Array.isArray(details?.modes_paiement)) {
      return details.modes_paiement.map((method) => ({
        ...method,
        payment_id: payment.id,
        invoice_id: payment.invoice_id,
      }));
    }
    if (payment.moyen_paiement && payment.moyen_paiement !== 'MULTI') {
      return [{
        moyen_paiement: payment.moyen_paiement,
        montant: Number(payment.montant || 0),
        payment_id: payment.id,
        invoice_id: payment.invoice_id,
      }];
    }
    return [];
  });
  const paymentMethod = payments.length > 1 || payments.some((payment) => payment.moyen_paiement === 'MULTI')
    ? 'MULTI'
    : payments[0]?.moyen_paiement || null;
  return {
    ...orderRows[0],
    montant_total: orderTotal,
    moyen_paiement: paymentMethod,
    modes_paiement: paymentModes,
    paiements: payments.map((payment) => ({
      payment_id: payment.id,
      invoice_id: payment.invoice_id,
      montant: Number(payment.montant || 0),
      moyen_paiement: payment.moyen_paiement,
    })),
    items,
  };
}

Orders.findAll = async function(options) {
  await ensureRestaurantSchema();
  const opts = options ? { ...options } : {};
  opts.whereSql = restaurantOrderScope(opts.whereSql);
  if (!opts.include_closed) {
    if (!opts.whereSql) {
      opts.whereSql = 'WHERE (cloturee = 0 OR cloturee IS NULL)';
    } else if (!opts.whereSql.includes('cloturee')) {
      const trimmed = opts.whereSql.trim();
      if (trimmed.toUpperCase().startsWith('WHERE')) {
        opts.whereSql = trimmed.replace(/^WHERE/i, 'WHERE (cloturee = 0 OR cloturee IS NULL) AND (') + ')';
      } else {
        opts.whereSql = '(cloturee = 0 OR cloturee IS NULL) AND (' + trimmed + ')';
      }
    }
  }
  const rows = await ordersFindAll.call(this, opts);
  return Promise.all(rows.map((row) => orderWithItems(row.id)));
};

Orders.count = async function(options) {
  const opts = options ? { ...options } : {};
  opts.whereSql = restaurantOrderScope(opts.whereSql);
  return ordersCount.call(this, opts);
};

Orders.findById = orderWithItems;
Orders.create = async function(data) {
  const row = await ordersCreate.call(this, data);
  return orderWithItems(row.id);
};
Orders.update = async function(id, data) {
  await ordersUpdate.call(this, id, data);
  return orderWithItems(id);
};
Orders.remove = async function(id) {
  return withTransaction(async (conn) => {
    const [orders] = await conn.query('SELECT id, table_id FROM orders WHERE id = ? LIMIT 1', [id]);
    if (!orders[0]) return false;

    await conn.query('DELETE FROM payments WHERE order_id = ?', [id]);
    await conn.query(
      `DELETE FROM financial_transactions
       WHERE module = 'RESTAURANT' AND reference_id = ?`,
      [id]
    );
    await conn.query('DELETE FROM order_items WHERE order_id = ?', [id]);
    const [result] = await conn.query('DELETE FROM orders WHERE id = ?', [id]);
    if (orders[0].table_id) {
      const [[activeOrder]] = await conn.query(
        `SELECT COUNT(*) AS total FROM orders
         WHERE table_id = ? AND statut NOT IN ('PAYEE', 'PAYE', 'ANNULEE')`,
        [orders[0].table_id]
      );
      if (Number(activeOrder.total) === 0) {
        await conn.query('UPDATE tables_restaurant SET statut = "LIBRE" WHERE id = ?', [orders[0].table_id]);
      }
    }
    return result.affectedRows > 0;
  });
};

async function closeAllRestaurantOrders(orderIds = []) {
  await ensureRestaurantSchema();
  return withTransaction(async (conn) => {
    const ids = [...new Set(orderIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
    let affectedRows = 0;
    if (ids.length > 0) {
      const [res] = await conn.query(
        'UPDATE orders SET cloturee = 1, cloture_at = NOW() WHERE id IN (?) AND (cloturee = 0 OR cloturee IS NULL)',
        [ids]
      );
      affectedRows = res.affectedRows;
    } else {
      const [res] = await conn.query(
        "UPDATE orders SET cloturee = 1, cloture_at = NOW() WHERE (source_module = 'RESTAURANT' OR source_module IS NULL) AND (cloturee = 0 OR cloturee IS NULL)"
      );
      affectedRows = res.affectedRows;
    }

    await conn.query(
      "UPDATE financial_transactions SET cloturee = 1, cloture_at = NOW() WHERE UPPER(COALESCE(module, '')) = 'RESTAURANT' AND (cloturee = 0 OR cloturee IS NULL)"
    );

    return { closed_orders: affectedRows, hidden_from_daily_caisse: true };
  });
}

async function ordersByTable(statutFilter = 'EN_COURS') {
  const [rows] = await pool.query(
    `SELECT * FROM orders WHERE source_module = 'RESTAURANT' AND statut = ? AND (cloturee = 0 OR cloturee IS NULL) ORDER BY created_at DESC`,
    [statutFilter]
  );
  return rows;
}

// Recipe helpers removed

module.exports = {
  TablesRestaurant, Orders, OrderItems,
  RestaurantCashiers, RestaurantSessions,
  createOrderWithItems, updateOrderWithItems, orderWithItems, ordersByTable, ensureRestaurantSchema,
  getRestaurantOrderTotal,
  closeAllRestaurantOrders,
};
