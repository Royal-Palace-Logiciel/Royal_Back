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
      await pool.query(`
        CREATE TABLE IF NOT EXISTS restaurant_product_accompaniments (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          product_id BIGINT UNSIGNED NOT NULL,
          nom VARCHAR(120) NOT NULL,
          sort_order INT NOT NULL DEFAULT 0,
          PRIMARY KEY (id),
          KEY idx_restaurant_accompaniments_product (product_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      const accompanimentColumns = new Set((await pool.query('SHOW COLUMNS FROM restaurant_product_accompaniments'))[0].map((column) => column.Field));
      if (!accompanimentColumns.has('stock_product_id')) {
        await pool.query('ALTER TABLE restaurant_product_accompaniments ADD COLUMN stock_product_id BIGINT UNSIGNED NULL AFTER product_id');
      }
      if (!accompanimentColumns.has('quantite_par_plat')) {
        await pool.query('ALTER TABLE restaurant_product_accompaniments ADD COLUMN quantite_par_plat DECIMAL(15,2) NOT NULL DEFAULT 1 AFTER nom');
      }
      const accompanimentIndexes = new Set((await pool.query('SHOW INDEX FROM restaurant_product_accompaniments'))[0].map((index) => index.Key_name));
      if (!accompanimentIndexes.has('idx_restaurant_accompaniments_stock_product')) {
        await pool.query('CREATE INDEX idx_restaurant_accompaniments_stock_product ON restaurant_product_accompaniments (stock_product_id)');
      }
      await pool.query(`
        CREATE TABLE IF NOT EXISTS restaurant_order_item_supplements (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          order_item_id BIGINT UNSIGNED NOT NULL,
          option_id BIGINT UNSIGNED NOT NULL,
          nom VARCHAR(120) NOT NULL,
          quantite DECIMAL(15,2) NOT NULL DEFAULT 1,
          prix_unitaire DECIMAL(15,2) NOT NULL,
          PRIMARY KEY (id),
          KEY idx_restaurant_order_item_supplements_item (order_item_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS restaurant_order_supplements (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          order_id BIGINT UNSIGNED NOT NULL,
          nom VARCHAR(120) NOT NULL,
          quantite DECIMAL(15,2) NOT NULL,
          prix_unitaire DECIMAL(15,2) NOT NULL,
          PRIMARY KEY (id),
          KEY idx_restaurant_order_supplements_order (order_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      const orderSupplementColumns = new Set((await pool.query('SHOW COLUMNS FROM restaurant_order_supplements'))[0].map((column) => column.Field));
      if (!orderSupplementColumns.has('stock_product_id')) {
        await pool.query('ALTER TABLE restaurant_order_supplements ADD COLUMN stock_product_id BIGINT UNSIGNED NULL AFTER order_id');
      }
      const orderSupplementIndexes = new Set((await pool.query('SHOW INDEX FROM restaurant_order_supplements'))[0].map((index) => index.Key_name));
      if (!orderSupplementIndexes.has('idx_restaurant_order_supplements_stock_product')) {
        await pool.query('CREATE INDEX idx_restaurant_order_supplements_stock_product ON restaurant_order_supplements (stock_product_id)');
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
async function createOrderWithItems({ clientId, tableId, items, supplements = [], notes, locationType, specialPersonName }) {
  await ensureRestaurantSchema();
  await stock.ensureStockSchema();
  return withTransaction(async (conn) => {
    const [[restaurantLocation]] = await conn.query(
      "SELECT id FROM stock_locations WHERE LOWER(TRIM(nom)) LIKE '%restaurant%' ORDER BY (LOWER(TRIM(nom)) = 'restaurant') DESC, (id = 2) DESC, id LIMIT 1"
    );
    if (!restaurantLocation) {
      throw ApiError.badRequest("Aucun emplacement de stock Restaurant n'est configuré.");
    }

    const [result] = await conn.query(
      `INSERT INTO orders (client_id, table_id, source_module, montant_total, statut, created_at, notes, location_type, special_person_name)
      VALUES (?, ?, 'RESTAURANT', 0, 'EN_ATTENTE', NOW(), ?, ?, ?)`,
      [clientId, tableId, notes || null, locationType || null, specialPersonName || null]
    );
    const orderId = result.insertId;
    let montantTotal = 0;

    for (const it of items) {
      const quantity = Number(it.quantite);
      await conn.query(
        `INSERT INTO order_items (order_id, product_id, quantite, prix_unitaire, cuisson)
         VALUES (?, ?, ?, ?, ?)`,
        [orderId, it.product_id, quantity, it.prix_unitaire, it.cuisson || null]
      );
      const [recipeRows] = await conn.query(
        `SELECT ri.ingredient_id, ingredient.nom AS ingredient_nom, ri.quantite,
                COALESCE(ri.unite, ingredient.unite) AS recette_unite, ingredient.unite AS stock_unite
         FROM recipes r
         JOIN recipe_items ri ON ri.recipe_id = r.id
         JOIN products ingredient ON ingredient.id = ri.ingredient_id
         WHERE r.product_id = ? AND r.id = (SELECT MAX(id) FROM recipes WHERE product_id = ?)
         ORDER BY r.id DESC, ri.id`,
        [Number(it.product_id), Number(it.product_id)]
      );
      for (const ingredient of recipeRows) {
        const stockQuantity = convertRecipeQuantity(
          Number(ingredient.quantite) * quantity,
          ingredient.recette_unite,
          ingredient.stock_unite
        );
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
      montantTotal += quantity * Number(it.prix_unitaire);

    }
    const supplementsTotal = await consumeRestaurantExtraStock(conn, {
      orderId,
      items,
      supplements,
      locationId: Number(restaurantLocation.id),
    });
    montantTotal += supplementsTotal;
    await conn.query('UPDATE orders SET montant_total = ? WHERE id = ?', [montantTotal, orderId]);
    const [orderRows] = await conn.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    const [orderSupplements] = await conn.query(
      'SELECT id, order_id, stock_product_id, nom, quantite, prix_unitaire FROM restaurant_order_supplements WHERE order_id = ? ORDER BY id',
      [orderId]
    );
    return {
      ...orderRows[0],
      supplements: orderSupplements.map((supplement) => ({
        ...supplement,
        id: Number(supplement.id),
        order_id: Number(supplement.order_id),
        quantite: Number(supplement.quantite),
        prix_unitaire: Number(supplement.prix_unitaire),
      })),
    };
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

async function consumeRestaurantExtraStock(conn, { orderId, items, supplements, locationId }) {
  let supplementsTotal = 0;
  for (const item of items) {
    const [accompaniments] = await conn.query(
      `SELECT a.stock_product_id, a.nom, a.quantite_par_plat, p.nom AS stock_product_nom
       FROM restaurant_product_accompaniments a
       JOIN products p ON p.id = a.stock_product_id
       WHERE a.product_id = ? AND p.source_module = 'RESTAURANT_EXTRA'
         AND p.type_produit = 'CONSOMMABLE' AND p.actif = 1`,
      [item.product_id]
    );
    for (const accompaniment of accompaniments) {
      try {
        await stock.recordMovement({
          conn,
          productId: Number(accompaniment.stock_product_id),
          locationId,
          type: 'SORTIE',
          quantite: Number(accompaniment.quantite_par_plat) * Number(item.quantite),
          sourceModule: 'RESTAURANT_ACCOMPANIMENT',
          referenceId: orderId,
          motif: `Accompagnement « ${accompaniment.stock_product_nom || accompaniment.nom} » utilisé pour la commande restaurant #${orderId}`,
          allowNegative: false,
        });
      } catch (error) {
        if (/^Stock insuffisant/i.test(error.message || '')) {
          throw ApiError.badRequest(`Stock insuffisant pour l’accompagnement « ${accompaniment.stock_product_nom || accompaniment.nom} » : ${error.message.replace(/^Stock insuffisant\s*:?\s*/i, '')}`);
        }
        throw error;
      }
    }
  }
  for (const supplement of supplements) {
    const [[stockProduct]] = await conn.query(
      `SELECT id, nom, prix_vente
       FROM products
       WHERE id = ? AND source_module = 'RESTAURANT_EXTRA'
         AND type_produit = 'CONSOMMABLE' AND actif = 1`,
      [supplement.stock_product_id]
    );
    if (!stockProduct) throw ApiError.badRequest('Un supplément sélectionné n’est pas un article de stock Restaurant valide.');
    const unitPrice = Number(stockProduct.prix_vente);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      throw ApiError.badRequest(`Le prix de vente de « ${stockProduct.nom} » doit être configuré dans le stock.`);
    }
    try {
      await stock.recordMovement({
        conn,
        productId: Number(stockProduct.id),
        locationId,
        type: 'SORTIE',
        quantite: supplement.quantite,
        sourceModule: 'RESTAURANT_ORDER_SUPPLEMENT',
        referenceId: orderId,
        motif: `Supplément « ${stockProduct.nom} » ajouté à la commande restaurant #${orderId}`,
        allowNegative: false,
      });
    } catch (error) {
      if (/^Stock insuffisant/i.test(error.message || '')) {
        throw ApiError.badRequest(`Stock insuffisant pour le supplément « ${stockProduct.nom} » : ${error.message.replace(/^Stock insuffisant\s*:?\s*/i, '')}`);
      }
      throw error;
    }
    await conn.query(
      `INSERT INTO restaurant_order_supplements (order_id, stock_product_id, nom, quantite, prix_unitaire)
       VALUES (?, ?, ?, ?, ?)`,
      [orderId, stockProduct.id, stockProduct.nom, supplement.quantite, unitPrice]
    );
    supplementsTotal += Number(supplement.quantite) * unitPrice;
  }
  return supplementsTotal;
}

async function restoreRestaurantExtraStock(conn, orderId) {
  const [movements] = await conn.query(
    `SELECT id, product_id, location_id, quantite
     FROM stock_movements
     WHERE reference_id = ? AND type_mouvement = 'SORTIE'
       AND source_module IN ('RESTAURANT_ACCOMPANIMENT', 'RESTAURANT_ORDER_SUPPLEMENT')
     FOR UPDATE`,
    [orderId]
  );
  for (const movement of movements) {
    await stock.recordMovement({
      conn,
      productId: Number(movement.product_id),
      locationId: Number(movement.location_id),
      type: 'ENTREE',
      quantite: Number(movement.quantite),
      sourceModule: 'RESTAURANT_ORDER_EDIT_RETURN',
      referenceId: orderId,
      motif: `Restitution du stock avant modification de la commande restaurant #${orderId}`,
    });
  }
  if (movements.length) {
    await conn.query(
      `UPDATE stock_movements SET source_module = 'RESTAURANT_ORDER_ADJUSTED' WHERE id IN (?)`,
      [movements.map((movement) => movement.id)]
    );
  }
}

async function getProductOrderOptions(productId) {
  await ensureRestaurantSchema();
  const [accompaniments] = await pool.query(
    `SELECT a.stock_product_id, a.nom, a.quantite_par_plat,
            p.nom AS stock_product_nom, p.unite,
            COALESCE(s.quantite, 0) AS stock_disponible
     FROM restaurant_product_accompaniments a
     LEFT JOIN products p ON p.id = a.stock_product_id
     LEFT JOIN stocks s ON s.product_id = p.id AND s.location_id = (
       SELECT id FROM stock_locations WHERE LOWER(TRIM(nom)) LIKE '%restaurant%' ORDER BY (LOWER(TRIM(nom)) = 'restaurant') DESC, (id = 2) DESC, id LIMIT 1
     )
     WHERE a.product_id = ? ORDER BY a.sort_order, a.id`,
    [productId]
  );
  return {
    accompagnements: accompaniments.map((item) => ({
      stock_product_id: item.stock_product_id === null ? null : Number(item.stock_product_id),
      nom: item.stock_product_nom || item.nom,
      quantite_par_plat: Number(item.quantite_par_plat || 1),
      unite: item.unite || null,
      stock_disponible: Number(item.stock_disponible || 0),
      legacy: item.stock_product_id === null,
    })),
  };
}

async function getRestaurantOrderOptions() {
  await ensureRestaurantSchema();
  const [accompaniments] = await pool.query(
    `SELECT a.product_id, a.stock_product_id, a.nom, a.quantite_par_plat,
            p.nom AS stock_product_nom, p.unite,
            COALESCE(s.quantite, 0) AS stock_disponible
     FROM restaurant_product_accompaniments a
     LEFT JOIN products p ON p.id = a.stock_product_id
     LEFT JOIN stocks s ON s.product_id = p.id AND s.location_id = (
       SELECT id FROM stock_locations WHERE LOWER(TRIM(nom)) LIKE '%restaurant%' ORDER BY (LOWER(TRIM(nom)) = 'restaurant') DESC, (id = 2) DESC, id LIMIT 1
     )
     ORDER BY a.product_id, a.sort_order, a.id`
  );
  const options = new Map();
  const ensureOptions = (productId) => {
    if (!options.has(Number(productId))) options.set(Number(productId), { product_id: Number(productId), accompagnements: [] });
    return options.get(Number(productId));
  };
  for (const item of accompaniments) ensureOptions(item.product_id).accompagnements.push({
    stock_product_id: item.stock_product_id === null ? null : Number(item.stock_product_id),
    nom: item.stock_product_nom || item.nom,
    quantite_par_plat: Number(item.quantite_par_plat || 1),
    unite: item.unite || null,
    stock_disponible: Number(item.stock_disponible || 0),
    legacy: item.stock_product_id === null,
  });
  return [...options.values()];
}

async function saveProductOrderOptions(productId, { accompagnements }) {
  await ensureRestaurantSchema();
  if (!Array.isArray(accompagnements)) {
    throw ApiError.badRequest('Les accompagnements doivent être fournis sous forme de liste.');
  }
  const normalizedAccompaniments = accompagnements.map((accompaniment) => {
    const stockProductId = Number(accompaniment?.stock_product_id);
    const quantity = Number(accompaniment?.quantite_par_plat);
    if (!Number.isInteger(stockProductId) || stockProductId <= 0
      || !Number.isFinite(quantity) || quantity <= 0) {
      throw ApiError.badRequest('Chaque accompagnement doit référencer un article de stock et une quantité positive.');
    }
    return { stock_product_id: stockProductId, quantite_par_plat: quantity };
  });
  if (normalizedAccompaniments.length > 20) {
    throw ApiError.badRequest('Un plat ne peut pas contenir plus de 20 accompagnements.');
  }
  await withTransaction(async (connection) => {
    const [products] = await connection.query(
      "SELECT id FROM products WHERE id = ? AND source_module = 'RESTAURANT' AND type_produit = 'PRODUIT_FINI' FOR UPDATE",
      [productId]
    );
    if (!products.length) throw ApiError.notFound(`Produit restaurant #${productId} introuvable`);

    for (const accompaniment of normalizedAccompaniments) {
      const [stockProducts] = await connection.query(
        `SELECT id FROM products
         WHERE id = ? AND source_module = 'RESTAURANT_EXTRA'
           AND type_produit = 'CONSOMMABLE' AND actif = 1
         FOR UPDATE`,
        [accompaniment.stock_product_id]
      );
      if (!stockProducts.length) {
        throw ApiError.badRequest('Un accompagnement doit référencer un article actif du stock dédié Restaurant.');
      }
    }
    await connection.query('DELETE FROM restaurant_product_accompaniments WHERE product_id = ?', [productId]);
    for (const [index, accompaniment] of normalizedAccompaniments.entries()) {
      await connection.query(
        `INSERT INTO restaurant_product_accompaniments
           (product_id, stock_product_id, nom, quantite_par_plat, sort_order)
         SELECT ?, p.id, p.nom, ?, ? FROM products p WHERE p.id = ?`,
        [productId, accompaniment.quantite_par_plat, index, accompaniment.stock_product_id]
      );
    }
  });
  return getProductOrderOptions(productId);
}

async function updateOrderWithItems({ orderId, clientId, tableId, items, supplements = [], notes, locationType, specialPersonName }) {
  await ensureRestaurantSchema();
  await stock.ensureStockSchema();
  return withTransaction(async (conn) => {
    const [existingRows] = await conn.query('SELECT id FROM orders WHERE id = ? LIMIT 1 FOR UPDATE', [orderId]);
    if (!existingRows[0]) return null;
    const [[restaurantLocation]] = await conn.query(
      "SELECT id FROM stock_locations WHERE LOWER(TRIM(nom)) LIKE '%restaurant%' ORDER BY (LOWER(TRIM(nom)) = 'restaurant') DESC, (id = 2) DESC, id LIMIT 1"
    );
    if (!restaurantLocation) throw ApiError.badRequest("Aucun emplacement de stock Restaurant n'est configuré.");
    await restoreRestaurantExtraStock(conn, Number(orderId));
    await conn.query(
      `UPDATE orders
       SET client_id = ?, table_id = ?, notes = ?, location_type = ?, special_person_name = ?
       WHERE id = ?`,
      [clientId || null, tableId || null, notes || null, locationType || null, specialPersonName || null, orderId]
    );
    await conn.query(
      `DELETE supplement FROM restaurant_order_item_supplements supplement
       JOIN order_items item ON item.id = supplement.order_item_id
       WHERE item.order_id = ?`,
      [orderId]
    );
    await conn.query('DELETE FROM restaurant_order_supplements WHERE order_id = ?', [orderId]);
    await conn.query('DELETE FROM order_items WHERE order_id = ?', [orderId]);
    let montantTotal = 0;
    for (const item of items) {
      const quantity = Number(item.quantite);
      await conn.query(
        `INSERT INTO order_items (order_id, product_id, quantite, prix_unitaire, cuisson)
         VALUES (?, ?, ?, ?, ?)`,
        [orderId, item.product_id, quantity, item.prix_unitaire, item.cuisson || null]
      );
      montantTotal += quantity * Number(item.prix_unitaire);
    }
    const supplementsTotal = await consumeRestaurantExtraStock(conn, {
      orderId: Number(orderId),
      items,
      supplements,
      locationId: Number(restaurantLocation.id),
    });
    montantTotal += supplementsTotal;
    await conn.query('UPDATE orders SET montant_total = ? WHERE id = ?', [montantTotal, orderId]);

    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    const [orderItems] = await conn.query(
      `SELECT oi.*, p.nom AS product_nom
       FROM order_items oi
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [orderId]
    );
    const [accompaniments] = orderItems.length
      ? await conn.query(
        'SELECT product_id, stock_product_id, nom, quantite_par_plat FROM restaurant_product_accompaniments WHERE product_id IN (?) ORDER BY sort_order, id',
        [[...new Set(orderItems.map((item) => Number(item.product_id)))]]
      )
      : [[]];
    const [orderSupplements] = await conn.query(
      'SELECT id, order_id, stock_product_id, nom, quantite, prix_unitaire FROM restaurant_order_supplements WHERE order_id = ? ORDER BY id',
      [orderId]
    );
    return {
      ...orders[0],
      montant_total: montantTotal,
      items: nestRestaurantOrderSupplements(orderItems, [], accompaniments),
      supplements: orderSupplements.map((supplement) => ({
        ...supplement,
        id: Number(supplement.id),
        order_id: Number(supplement.order_id),
        quantite: Number(supplement.quantite),
        prix_unitaire: Number(supplement.prix_unitaire),
      })),
    };
  });
}

function getRestaurantOrderTotal(order, items) {
  const storedTotal = Number(order.montant_total || 0);
  if (Number.isFinite(storedTotal) && storedTotal > 0) return storedTotal;
  const itemsTotal = items.reduce(
    (sum, item) => sum + Number(item.quantite || 0) * Number(item.prix_unitaire || 0)
      + (item.supplements || []).reduce((supplementTotal, supplement) => supplementTotal
        + Number(item.quantite || 0) * Number(supplement.quantite || 0) * Number(supplement.prix_unitaire || 0), 0),
    0
  );
  const supplementsTotal = (order.supplements || []).reduce(
    (sum, supplement) => sum + Number(supplement.quantite || 0) * Number(supplement.prix_unitaire || 0),
    0
  );
  return itemsTotal + supplementsTotal;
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
    `SELECT oi.*, p.nom AS product_nom
     FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ?`,
    [orderId]
  );
  const [supplements] = await pool.query(
    `SELECT s.* FROM restaurant_order_item_supplements s
     JOIN order_items oi ON oi.id = s.order_item_id
     WHERE oi.order_id = ?`,
    [orderId]
  );
  const [orderSupplements] = await pool.query(
    'SELECT id, order_id, stock_product_id, nom, quantite, prix_unitaire FROM restaurant_order_supplements WHERE order_id = ? ORDER BY id',
    [orderId]
  );
  const [accompaniments] = items.length
    ? await pool.query(
      'SELECT product_id, stock_product_id, nom, quantite_par_plat FROM restaurant_product_accompaniments WHERE product_id IN (?) ORDER BY sort_order, id',
      [[...new Set(items.map((item) => Number(item.product_id)))]]
    )
    : [[]];
  const itemsWithSupplements = nestRestaurantOrderSupplements(items, supplements, accompaniments);
  const normalizedOrderSupplements = orderSupplements.map((supplement) => ({
    ...supplement,
    id: Number(supplement.id),
    order_id: Number(supplement.order_id),
    quantite: Number(supplement.quantite),
    prix_unitaire: Number(supplement.prix_unitaire),
  }));
  const orderWithSupplements = { ...orderRows[0], supplements: normalizedOrderSupplements };
  const orderTotal = getRestaurantOrderTotal(orderWithSupplements, itemsWithSupplements);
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
    supplements: normalizedOrderSupplements,
    moyen_paiement: paymentMethod,
    modes_paiement: paymentModes,
    paiements: payments.map((payment) => ({
      payment_id: payment.id,
      invoice_id: payment.invoice_id,
      montant: Number(payment.montant || 0),
      moyen_paiement: payment.moyen_paiement,
    })),
    items: itemsWithSupplements,
  };
}

function nestRestaurantOrderSupplements(items, supplements, accompaniments) {
  const supplementByParent = new Map();
  const accompanimentByProduct = new Map();
  for (const supplement of supplements) {
    const itemSupplements = supplementByParent.get(Number(supplement.order_item_id)) || [];
    itemSupplements.push({
      id: Number(supplement.id),
      option_id: Number(supplement.option_id || 0),
      nom: supplement.nom,
      quantite: Number(supplement.quantite),
      prix_unitaire: Number(supplement.prix_unitaire),
    });
    supplementByParent.set(Number(supplement.order_item_id), itemSupplements);
  }
  for (const accompaniment of accompaniments) {
    const productAccompaniments = accompanimentByProduct.get(Number(accompaniment.product_id)) || [];
    productAccompaniments.push({
      stock_product_id: accompaniment.stock_product_id === null ? null : Number(accompaniment.stock_product_id),
      nom: accompaniment.nom,
      quantite_par_plat: Number(accompaniment.quantite_par_plat || 1),
    });
    accompanimentByProduct.set(Number(accompaniment.product_id), productAccompaniments);
  }
  return items.map((item) => ({
    ...item,
    supplements: supplementByParent.get(Number(item.id)) || [],
    accompagnements: accompanimentByProduct.get(Number(item.product_id)) || [],
  }));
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
    await conn.query('DELETE FROM restaurant_order_supplements WHERE order_id = ?', [id]);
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
  consumeRestaurantExtraStock,
  getProductOrderOptions, getRestaurantOrderOptions, saveProductOrderOptions,
  getRestaurantOrderTotal,
  closeAllRestaurantOrders,
};
