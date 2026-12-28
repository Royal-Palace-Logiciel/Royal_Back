// controllers/restaurantController.js
const resto = require('../models/restaurantModel');
const { createCrudController } = require('./controllerFactory');
const ApiError = require('../utils/ApiError');
const { ok, created, noContent } = require('../utils/apiResponse');
const { pool, withTransaction } = require('../config/db');
const stock = require('../models/stockModel');
const PDFDocument = require('pdfkit');
const { getRestaurantReport, saveRestaurantReport } = require('../models/restaurantReport.model');
const { getProductHistory } = require('../models/restaurantProductHistory.model');
const conferenceRoom = require('../models/conferenceRoom.model');
const { validateRestaurantPayment } = require('../utils/restaurantPaymentRules');

// Simple HTML escaper for values interpolated into the invoice template
function escapeHtml(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const unitFamily = (value) => {
  const unit = String(value || '').trim().toUpperCase();
  if (['G', 'GR', 'GRAMME', 'GRAMMES', 'KG', 'KILO', 'KILOGRAMME', 'KILOGRAMMES'].includes(unit)) return 'MASSE';
  if (['ML', 'MILLILITRE', 'MILLILITRES', 'CL', 'CENTILITRE', 'CENTILITRES', 'L', 'LITRE', 'LITRES'].includes(unit)) return 'VOLUME';
  return `UNITE:${unit}`;
};

const tablesCrud = createCrudController(resto.TablesRestaurant, { filterable: ['statut'] });
const ordersCrud = createCrudController(resto.Orders, { filterable: ['client_id', 'statut', 'source_module'] });

async function getRestaurantReportHandler(req, res) {
  return ok(res, await getRestaurantReport(req.params.date));
}

async function getHotelBreakfastReportHandler(req, res) {
  const date = String(req.query.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw ApiError.badRequest('date invalide');
  const [items] = await pool.query(
    `SELECT COALESCE(NULLIF(r.pdj_article_nom, ''), 'Petit-déjeuner continental') AS article,
            COUNT(*) AS quantite, SUM(r.pdj_tarif) AS montant
       FROM reservations r
      WHERE COALESCE(NULLIF(r.formule_repas, ''), CASE WHEN r.pdj_inclus = 1 THEN 'PETIT_DEJEUNER' ELSE 'SANS_PENSION' END) <> 'SANS_PENSION'
        AND r.date_arrivee <= ? AND r.date_depart > ?
        AND r.statut NOT IN ('ANNULEE', 'NO_SHOW')
      GROUP BY COALESCE(NULLIF(r.pdj_article_nom, ''), 'Petit-déjeuner continental')
      ORDER BY article`,
    [date, date]
  );
  return ok(res, {
    items: items.map((item) => ({ article: item.article, quantite: Number(item.quantite || 0), montant: Number(item.montant || 0) })),
    total: items.reduce((sum, item) => sum + Number(item.montant || 0), 0),
  });
}

async function listConferenceBookingsHandler(req, res) {
  return ok(res, await conferenceRoom.listBookings({ startDate: req.query.start_date, endDate: req.query.end_date }));
}

async function createConferenceBookingHandler(req, res) {
  const data = await conferenceRoom.createBooking({
    salle: req.body?.salle,
    duree: req.body?.duree,
    dateReservation: req.body?.date_reservation,
    client: req.body?.client,
    moyenPaiement: req.body?.moyen_paiement,
    userId: req.user?.id_admin,
  });
  return created(res, data);
}

async function saveRestaurantReportHandler(req, res) {
  const { reportDate, personnel, manual, metrics } = req.body || {};
  return ok(res, await saveRestaurantReport({
    reportDate,
    personnel,
    manual,
    metrics,
    createdBy: req.user?.id_admin ?? null,
  }));
}

async function getProductHistoryHandler(req, res) {
  const { dateFrom, dateTo, productName } = req.query;
  const history = await getProductHistory({ dateFrom, dateTo, productName });
  return ok(res, history);
}

async function restaurantSalesQuantitiesHandler(req, res) {
  const year = Number(req.query.year);
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getFullYear()) {
    throw ApiError.badRequest('Une année valide est requise');
  }
  await resto.ensureRestaurantSchema();
  const sales = await getProductHistory({ dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` });
  return ok(res, sales);
}

const orderItemsCrud = createCrudController(resto.OrderItems, { filterable: ['order_id', 'product_id'] });
// Recipes removed: feature deprecated
const cashiersCrud = createCrudController(resto.RestaurantCashiers, { filterable: ['statut'] });
const sessionsCrud = createCrudController(resto.RestaurantSessions, { filterable: ['cashier_id', 'user_id'] });

const normalizeRestaurantProductName = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

async function nextRestaurantProductCode() {
  const year = new Date().getFullYear();
  const [[row]] = await pool.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(SUBSTRING(code, 5), '/', 1) AS UNSIGNED)), 0) AS last_number
       FROM products
      WHERE source_module = 'RESTAURANT'
        AND code REGEXP ?`,
    [`^PLAT[0-9]+/${year}$`]
  );
  return `PLAT${String(Number(row.last_number) + 1).padStart(2, '0')}/${year}`;
}

// Override productsCrud to only return menu items (PRODUIT_FINI) for restaurant
const productsCrud = {
  ...createCrudController(stock.Products, { filterable: ['category_id', 'subcategory_id', 'actif'] }),
  list: async (req, res) => {
    await stock.ensureStockSchema();
    const { category_id, subcategory_id, actif } = req.query;
    let whereSql = "WHERE p.type_produit = 'PRODUIT_FINI' AND p.source_module = 'RESTAURANT'";
    const params = [];

    if (category_id) {
      whereSql += ' AND p.category_id = ?';
      params.push(category_id);
    }
    if (subcategory_id) {
      whereSql += ' AND p.subcategory_id = ?';
      params.push(subcategory_id);
    }
    if (actif !== undefined) {
      whereSql += ' AND p.actif = ?';
      params.push(actif);
    }

    const [rows] = await pool.query(
      `SELECT p.*, c.nom AS category_nom, sc.nom AS subcategory_nom,
              COALESCE((SELECT SUM(s.quantite)
                        FROM stocks s
                        JOIN stock_locations sl ON sl.id = s.location_id
                        WHERE s.product_id = p.id AND LOWER(sl.nom) LIKE '%restaurant%'), 0) AS quantite_stock
       FROM products p 
       LEFT JOIN categories c ON c.id = p.category_id 
       LEFT JOIN subcategories sc ON sc.id = p.subcategory_id 
       ${whereSql} 
       ORDER BY c.nom, p.nom`,
      params
    );
    return ok(res, rows);
  },
  getOne: async (req, res) => {
    const product = await stock.Products.findById(req.params.id);
    if (!product || product.source_module !== 'RESTAURANT') {
      throw ApiError.notFound(`Produit restaurant #${req.params.id} introuvable`);
    }
    return ok(res, product);
  },
  getRecipe: async (req, res) => {
    await resto.ensureRestaurantSchema();
    const product = await stock.Products.findById(req.params.id);
    if (!product || product.source_module !== 'RESTAURANT') {
      throw ApiError.notFound(`Produit restaurant #${req.params.id} introuvable`);
    }
    const [ingredients] = await pool.query(
      `SELECT ri.ingredient_id, ri.quantite, COALESCE(ri.unite, p.unite) AS unite, p.nom AS ingredient_nom
       FROM recipes r
       JOIN recipe_items ri ON ri.recipe_id = r.id
       JOIN products p ON p.id = ri.ingredient_id
       WHERE r.product_id = ? AND r.id = (SELECT MAX(id) FROM recipes WHERE product_id = ?)
       ORDER BY r.id DESC, ri.id`,
      [req.params.id, req.params.id]
    );
    return ok(res, ingredients);
  },
  saveRecipe: async (req, res) => {
    await resto.ensureRestaurantSchema();
    const productId = Number(req.params.id);
    const ingredients = req.body?.ingredients;
    if (!Number.isInteger(productId) || productId <= 0 || !Array.isArray(ingredients)) {
      throw ApiError.badRequest('Une liste d’ingrédients valide est requise');
    }
    const normalizedIngredients = ingredients.map((ingredient) => ({
      ingredient_id: Number(ingredient.ingredient_id),
      quantite: Number(ingredient.quantite),
      unite: String(ingredient.unite || '').trim(),
    }));
    if (normalizedIngredients.some((ingredient) =>
      !Number.isInteger(ingredient.ingredient_id) || ingredient.ingredient_id <= 0 ||
      !Number.isFinite(ingredient.quantite) || ingredient.quantite <= 0
    )) {
      throw ApiError.badRequest('Chaque ingrédient doit avoir une quantité positive valide');
    }
    if (new Set(normalizedIngredients.map((ingredient) => ingredient.ingredient_id)).size !== normalizedIngredients.length) {
      throw ApiError.badRequest('Un ingrédient ne peut apparaître qu’une seule fois dans la recette');
    }

    await withTransaction(async (connection) => {
      const [products] = await connection.query(
        "SELECT id FROM products WHERE id = ? AND source_module = 'RESTAURANT' FOR UPDATE",
        [productId]
      );
      if (!products.length) {
        throw ApiError.notFound(`Produit restaurant #${productId} introuvable`);
      }

      if (normalizedIngredients.length) {
        const ids = normalizedIngredients.map((ingredient) => ingredient.ingredient_id);
        const [availableIngredients] = await connection.query(
          `SELECT id, unite FROM products
           WHERE id IN (?) AND source_module = 'RESTAURANT' AND type_produit = 'MATIERE_PREMIERE' AND actif = 1`,
          [ids]
        );
        if (availableIngredients.length !== ids.length) {
          throw ApiError.badRequest('Un ou plusieurs ingrédients ne sont pas disponibles dans le stock restaurant');
        }
        const ingredientById = new Map(availableIngredients.map((item) => [Number(item.id), item]));
        for (const ingredient of normalizedIngredients) {
          const stockUnit = ingredientById.get(ingredient.ingredient_id)?.unite;
          if (!ingredient.unite || unitFamily(ingredient.unite) !== unitFamily(stockUnit)) {
            throw ApiError.badRequest(`L’unité ${ingredient.unite || '(vide)'} ne correspond pas à l’unité de stock ${stockUnit || ''}`);
          }
        }
      }

      const [recipes] = await connection.query(
        'SELECT id FROM recipes WHERE product_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
        [productId]
      );
      let recipeId;
      if (recipes.length) {
        recipeId = recipes[0].id;
        await connection.query('DELETE FROM recipe_items WHERE recipe_id = ?', [recipeId]);
        await connection.query('UPDATE recipes SET nom = ?, updated_at = NOW() WHERE id = ?', [`Recette: ${productId}`, recipeId]);
      } else {
        const [result] = await connection.query(
          'INSERT INTO recipes (product_id, nom, created_at, updated_at) VALUES (?, ?, NOW(), NOW())',
          [productId, `Recette: ${productId}`]
        );
        recipeId = result.insertId;
      }

      if (normalizedIngredients.length) {
        const values = normalizedIngredients.map((ingredient) => [recipeId, ingredient.ingredient_id, ingredient.quantite, ingredient.unite || null]);
        await connection.query(
          'INSERT INTO recipe_items (recipe_id, ingredient_id, quantite, unite) VALUES ?',
          [values]
        );
      }
    });
    return ok(res, { product_id: productId, ingredients: normalizedIngredients });
  },
  nextCode: async (req, res) => ok(res, { code: await nextRestaurantProductCode() }),
  create: async (req, res) => {
    const productName = String(req.body?.nom || '').trim();
    const normalizedName = normalizeRestaurantProductName(productName);
    const productType = String(req.body?.type_produit || 'PRODUIT_FINI');
    const sourceModule = productType === 'CONSOMMABLE' ? 'RESTAURANT_EXTRA' : 'RESTAURANT';
    const [restaurantProducts] = await pool.query(
      'SELECT id, nom FROM products WHERE source_module = ? AND type_produit = ? AND actif = 1',
      [sourceModule, productType]
    );
    const matchingProducts = normalizedName ? restaurantProducts.filter(
      (product) => normalizeRestaurantProductName(product.nom) === normalizedName
    ) : [];
    if (matchingProducts.length > 0) {
      const productIds = matchingProducts.map((product) => product.id);
      const [stockRows] = await pool.query(
        'SELECT product_id FROM stocks WHERE product_id IN (?)',
        [productIds]
      );
      const productsWithStock = new Set(stockRows.map((row) => Number(row.product_id)));
      if (matchingProducts.some((product) => productsWithStock.has(Number(product.id)))) {
        throw ApiError.conflict(`Le produit « ${productName} » est déjà enregistré et ne peut pas être ajouté une deuxième fois.`);
      }

      const product = await stock.Products.update(matchingProducts[0].id, {
        ...req.body,
        nom: productName,
        source_module: sourceModule,
        actif: true,
      });
      return ok(res, product);
    }

    const code = productType === 'CONSOMMABLE' ? `EXTRA-${Date.now()}` : await nextRestaurantProductCode();
    const product = await stock.Products.create({ ...req.body, nom: productName, code, source_module: sourceModule });
    return created(res, product);
  },
  update: async (req, res) => {
    const product = await stock.Products.findById(req.params.id);
    if (!product || !['RESTAURANT', 'RESTAURANT_EXTRA'].includes(product.source_module)) {
      throw ApiError.notFound(`Produit restaurant #${req.params.id} introuvable`);
    }
    return ok(res, await stock.Products.update(req.params.id, { ...req.body, source_module: product.source_module }));
  },
  remove: async (req, res) => {
    await resto.ensureRestaurantSchema();
    await stock.ensureStockSchema();
    const result = await withTransaction(async (connection) => {
      const [products] = await connection.query(
        'SELECT id, source_module FROM products WHERE id = ? FOR UPDATE',
        [req.params.id]
      );
      const product = products[0];
      if (!product || !['RESTAURANT', 'RESTAURANT_EXTRA'].includes(product.source_module)) {
        throw ApiError.notFound(`Produit restaurant #${req.params.id} introuvable`);
      }

      const [[accompanimentLink]] = await connection.query(
        'SELECT COUNT(*) AS total FROM restaurant_product_accompaniments WHERE stock_product_id = ?',
        [product.id]
      );
      if (Number(accompanimentLink.total) > 0) {
        throw ApiError.conflict('Cet article est configuré comme accompagnement inclus. Retirez-le des fiches de plats avant de le supprimer.');
      }
      const [[history]] = await connection.query(
        `SELECT
           (SELECT COUNT(*) FROM restaurant_order_supplements WHERE stock_product_id = ?) +
           (SELECT COUNT(*) FROM stock_movements WHERE product_id = ?) AS total`,
        [product.id, product.id]
      );
      if (Number(history.total) > 0) {
        await connection.query('UPDATE products SET actif = 0 WHERE id = ?', [product.id]);
        return { deleted: false, archived: true };
      }

      await connection.query('DELETE FROM stocks WHERE product_id = ?', [product.id]);

      try {
        await connection.query('DELETE FROM products WHERE id = ?', [product.id]);
        return { deleted: true };
      } catch (error) {
        if (error.code !== 'ER_ROW_IS_REFERENCED_2') throw error;
        await connection.query('UPDATE products SET actif = 0 WHERE id = ?', [product.id]);
        return { deleted: false, archived: true };
      }
    });
    return ok(res, result);
  }
};

function normalizeRestaurantOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw ApiError.badRequest('items requis (au moins une ligne)');
  }
  return items.map((item) => {
    const quantity = Number(item?.quantite);
    const unitPrice = Number(item?.prix_unitaire);
    const offert = item.offert === true || item.offert === 1 || item.offert === '1';
    if (!Number.isInteger(Number(item?.product_id)) || Number(item.product_id) <= 0
      || !Number.isFinite(quantity) || quantity <= 0
      || (!offert && (!Number.isFinite(unitPrice) || unitPrice < 0))) {
      throw ApiError.badRequest('Chaque plat doit avoir un produit et une quantité valides.');
    }
    if (item.supplements !== undefined && (!Array.isArray(item.supplements) || item.supplements.length > 0)) {
      throw ApiError.badRequest('Les suppléments doivent être saisis au niveau de la commande, pas du plat.');
    }
    return {
      ...item,
      product_id: Number(item.product_id),
      quantite: quantity,
      prix_unitaire: offert ? 0 : unitPrice,
      offert,
    };
  });
}

function assertNoStockSupplements(supplements) {
  if (supplements !== undefined && (!Array.isArray(supplements) || supplements.length > 0)) {
    throw ApiError.badRequest('Les accompagnements et suppléments doivent être ajoutés comme des plats du menu.');
  }
}

function isAccompanimentCategory(categoryName) {
  const normalizedName = String(categoryName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLocaleLowerCase('fr-FR');
  return normalizedName === 'accompagnement' || normalizedName === 'accompagnements';
}

function validateOfferedOrderItems(items, products) {
  const productById = new Map(products.map((product) => [Number(product.id), product]));
  for (const item of items) {
    if (item.offert && !isAccompanimentCategory(productById.get(item.product_id)?.category_name)) {
      throw ApiError.badRequest('Seuls les plats de la catégorie Accompagnements peuvent être offerts.');
    }
  }
}

async function createOrderHandler(req, res) {
  console.debug('[restaurant] createOrderHandler body:', JSON.stringify(req.body));
  const { client_id, table_id, notes, location_type, special_person_name } = req.body;
  const items = normalizeRestaurantOrderItems(req.body?.items);
  assertNoStockSupplements(req.body?.supplements);

  try {
    if (client_id) {
      const [[client]] = await pool.query('SELECT id FROM clients WHERE id = ? LIMIT 1', [client_id]);
      if (!client) throw ApiError.badRequest(`client_id ${client_id} introuvable`);
    }

    if (table_id) {
      const [[tableRow]] = await pool.query('SELECT id FROM tables_restaurant WHERE id = ? LIMIT 1', [table_id]);
      if (!tableRow) throw ApiError.badRequest(`table_id ${table_id} introuvable`);
    }

    const productIds = items.map((it) => Number(it.product_id)).filter(Boolean);
    if (!productIds.length) throw ApiError.badRequest('Chaque ligne doit contenir product_id valide');
    const placeholders = productIds.map(() => '?').join(',');
    const [foundProducts] = await pool.query(
      `SELECT p.id, c.nom AS category_name FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.id IN (${placeholders})
         AND p.source_module = 'RESTAURANT' AND p.type_produit = 'PRODUIT_FINI' AND p.actif = 1`,
      productIds
    );
    const foundIds = new Set(foundProducts.map((p) => Number(p.id)));
    const missing = productIds.filter((id) => !foundIds.has(id));
    if (missing.length) throw ApiError.badRequest(`product_id introuvable: ${missing.join(',')}`);
    validateOfferedOrderItems(items, foundProducts);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error('[restaurant] validation error', err);
    throw ApiError.badRequest('Données de référence invalides');
  }

  const order = await resto.createOrderWithItems({ clientId: client_id, tableId: table_id, items, notes, locationType: location_type, specialPersonName: special_person_name });
  return created(res, order);
}

async function updateOrderHandler(req, res) {
  const { client_id, table_id, notes, location_type, special_person_name } = req.body;
  const items = normalizeRestaurantOrderItems(req.body?.items);
  assertNoStockSupplements(req.body?.supplements);

  const productIds = items.map((item) => Number(item.product_id)).filter(Boolean);
  const placeholders = productIds.map(() => '?').join(',');
  const [foundProducts] = await pool.query(
    `SELECT p.id, c.nom AS category_name FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id IN (${placeholders})
       AND p.source_module = 'RESTAURANT' AND p.type_produit = 'PRODUIT_FINI' AND p.actif = 1`,
    productIds
  );
  const foundIds = new Set(foundProducts.map((product) => Number(product.id)));
  const missing = productIds.filter((id) => !foundIds.has(id));
  if (missing.length) throw ApiError.badRequest(`product_id introuvable: ${missing.join(',')}`);
  validateOfferedOrderItems(items, foundProducts);

  const order = await resto.updateOrderWithItems({
    orderId: req.params.id,
    clientId: client_id,
    tableId: table_id,
    items,
    notes,
    locationType: location_type,
    specialPersonName: special_person_name,
  });
  if (!order) throw ApiError.notFound(`Commande #${req.params.id} introuvable`);
  return ok(res, order);
}

async function orderDetailHandler(req, res) {
  const order = await resto.orderWithItems(req.params.id);
  if (!order) throw ApiError.notFound(`Commande #${req.params.id} introuvable`);
  return ok(res, order);
}

async function orderInvoiceHandler(req, res) {
  const order = await resto.orderWithItems(req.params.id);
  if (!order) throw ApiError.notFound(`Commande #${req.params.id} introuvable`);

  let client = null;
  if (order.client_id) {
    const [[c]] = await pool.query('SELECT * FROM clients WHERE id = ? LIMIT 1', [order.client_id]);
    client = c || null;
  }

  const rows = order.items || [];
  const total = Number(order.montant_total || resto.getRestaurantOrderTotal(order, rows));

  const date = order.created_at ? new Date(order.created_at).toLocaleString() : '';
  const tableNum = order.table_numero || '';

  const invoiceRows = [
    ...rows.flatMap((r) => [
      { nom: `${r.product_nom || `#${r.product_id || ''}`}${r.accompagnements?.length ? ` — Accompagnement inclus : ${r.accompagnements.map((item) => item.nom).join(', ')}` : ''}${r.cuisson ? ` (${r.cuisson})` : ''}${r.offert ? ' (Offert)' : ''}`, quantite: Number(r.quantite || 0), prix_unitaire: Number(r.prix_unitaire || 0) },
      ...(r.supplements || []).map((supplement) => ({
        nom: `Supplément : ${supplement.nom}`,
        quantite: Number(r.quantite || 0) * Number(supplement.quantite || 0),
        prix_unitaire: Number(supplement.prix_unitaire || 0),
      })),
    ]),
    ...(order.supplements || []).map((supplement) => ({
      nom: `Supplément : ${supplement.nom}`,
      quantite: Number(supplement.quantite || 0),
      prix_unitaire: Number(supplement.prix_unitaire || 0),
    })),
  ];
  const rowsHtml = invoiceRows.map((r, idx) => {
      const qty = r.quantite;
      const pu = r.prix_unitaire;
      const lineTotal = (qty * pu).toFixed(2);
      return `
        <tr>
          <td class="cell-center">${idx + 1}</td>
          <td>${escapeHtml(r.nom)}</td>
          <td class="cell-center">${qty}</td>
          <td class="cell-right">${pu.toFixed(2)}</td>
          <td class="cell-right">${lineTotal}</td>
        </tr>`;
  }).join('');

  const clientBlock = client
    ? `<div class="client"><strong>Client</strong><div>${escapeHtml((client.nom || client.name || '') + (client.prenom ? ' ' + client.prenom : ''))}</div><div>${escapeHtml(client.telephone || client.phone || '')}</div><div>${escapeHtml(client.email || '')}</div></div>`
    : '';

  const notesBlock = order.notes
    ? `<div class="notes" style="margin-top:6px;padding:4px;background:#f9f9f9;border:1px solid #ddd;font-size:11px;"><strong>Notes:</strong> ${escapeHtml(order.notes)}</div>`
    : '';

  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8">
      <title>Facture #${order.id}</title>
      <style>
        body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#000;margin:0;padding:12px}
        .invoice{max-width:380px;margin:0 auto;background:#fff;padding:8px}
        h2{margin:6px 0;font-size:16px;text-align:center}
        .meta{font-size:12px;margin-bottom:6px}
        .client{font-size:12px;margin-bottom:6px}
        table{width:100%;border-collapse:collapse;font-size:12px}
        thead th, tbody td{border:1px solid #000;padding:6px}
        thead th{background:#f0f0f0}
        .cell-right{text-align:right}
        .cell-center{text-align:center}
        .footer{margin-top:8px;font-size:11px;text-align:center;color:#444}
        @media print{body{padding:0} .invoice{box-shadow:none}}
      </style>
    </head>
    <body>
      <div class="invoice">
        <h2>Facture #${order.id}</h2>
        <div class="meta">Date: ${escapeHtml(date)}${tableNum ? ' • Table: ' + escapeHtml(String(tableNum)) : ''}</div>
        ${clientBlock}
        ${notesBlock}
        <table>
          <thead>
            <tr>
              <th style="width:30px">#</th>
              <th>Produit</th>
              <th style="width:50px">Qté</th>
              <th style="width:70px">PU</th>
              <th style="width:80px">Montant</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="3"></td>
              <td class="cell-right">Total</td>
              <td class="cell-right">${Number(total).toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>
        <div class="footer">Imprimé depuis Royal Palace — Antsirabe</div>
      </div>
    </body>
  </html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(html);
}

async function orderInvoicePdfHandler(req, res) {
  const order = await resto.orderWithItems(req.params.id);
  if (!order) throw ApiError.notFound(`Commande #${req.params.id} introuvable`);

  let client = null;
  if (order.client_id) {
    const [[c]] = await pool.query('SELECT * FROM clients WHERE id = ? LIMIT 1', [order.client_id]);
    client = c || null;
  }

  const rows = order.items || [];
  const total = Number(order.montant_total || resto.getRestaurantOrderTotal(order, rows));
  const date = order.created_at ? new Date(order.created_at).toLocaleString() : '';
  const tableNum = order.table_numero || '';

  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="facture_commande_${order.id}.pdf"`);
  doc.pipe(res);

  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  let y = 40;

  doc.font('Helvetica-Bold').fontSize(14).text("Royal Palace", left, y);
  doc.fontSize(10).fillColor('#000').text(`Facture #${order.id}`, right - 150, y, { width: 150, align: 'right' });
  doc.fontSize(9).fillColor('#444').text(`${date}`, right - 150, y + 16, { width: 150, align: 'right' });
  y += 36;

  doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor('#cccccc').stroke();
  y += 8;

  if (client) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text('Client:', left, y);
    doc.font('Helvetica').fontSize(9).fillColor('#000').text(`${client.nom || client.name || ''} ${client.prenom || ''}`, left + 50, y);
    if (client.telephone) doc.text(`${client.telephone}`, left + 50, y + 12);
    if (client.email) doc.text(`${client.email}`, left + 50, y + 24);
  } else {
    doc.font('Helvetica').fontSize(9).fillColor('#000').text('Client: (non renseigné)', left, y);
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#000').text('Statut:', right - 150, y);
  doc.font('Helvetica').fontSize(9).fillColor('#000').text(`${order.statut || ''}`, right - 90, y);
  y += 40;

  if (order.notes) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#000').text('Notes:', left, y);
    doc.font('Helvetica').fontSize(9).fillColor('#000').text(order.notes, left + 50, y, { width: right - left - 50 });
    y += 24;
  }

  const col = {
    no: left + 2,
    desc: left + 40,
    qty: left + 260,
    pu: left + 320,
    amount: right - 80,
  };
  const rowHeight = 20;

  doc.rect(left, y - 4, right - left, rowHeight).fill('#f3f4f6').fillColor('#000');
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#000');
  doc.text('#', col.no, y, { width: 30, align: 'left' });
  doc.text('Produit', col.desc, y, { width: 200, align: 'left' });
  doc.text('Qté', col.qty, y, { width: 40, align: 'right' });
  doc.text('PU', col.pu, y, { width: 60, align: 'right' });
  doc.text('Montant', col.amount, y, { width: 80, align: 'right' });
  y += rowHeight + 2;

  doc.font('Helvetica').fontSize(9).fillColor('#000');
  const invoiceRows = [
    ...rows.flatMap((r) => [
      { nom: `${r.product_nom || `#${r.product_id || ''}`}${r.accompagnements?.length ? ` — Accompagnement inclus : ${r.accompagnements.map((item) => item.nom).join(', ')}` : ''}${r.cuisson ? ` (${r.cuisson})` : ''}${r.offert ? ' (Offert)' : ''}`, quantite: Number(r.quantite || 0), prix_unitaire: Number(r.prix_unitaire || 0) },
      ...(r.supplements || []).map((supplement) => ({
        nom: `Supplément : ${supplement.nom}`,
        quantite: Number(r.quantite || 0) * Number(supplement.quantite || 0),
        prix_unitaire: Number(supplement.prix_unitaire || 0),
      })),
    ]),
    ...(order.supplements || []).map((supplement) => ({
      nom: `Supplément : ${supplement.nom}`,
      quantite: Number(supplement.quantite || 0),
      prix_unitaire: Number(supplement.prix_unitaire || 0),
    })),
  ];
  invoiceRows.forEach((r, idx) => {
    const qty = r.quantite;
    const pu = r.prix_unitaire;
    const lineTotal = (qty * pu).toFixed(2);

    if (y > doc.page.height - 80) {
      doc.addPage();
      y = 40;
    }

    doc.text(String(idx + 1), col.no, y, { width: 30, align: 'left' });
    const descriptionHeight = doc.heightOfString(r.nom, { width: 220 });
    doc.text(r.nom, col.desc, y, { width: 220, align: 'left' });
    doc.text(String(qty), col.qty, y, { width: 40, align: 'right' });
    doc.text(pu.toFixed(2), col.pu, y, { width: 60, align: 'right' });
    doc.text(lineTotal, col.amount, y, { width: 80, align: 'right' });

    y += Math.max(rowHeight - 4, descriptionHeight + 2);
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.4).strokeColor('#e2e8f0').stroke();
    y += 6;
  });

  if (y > doc.page.height - 120) {
    doc.addPage();
    y = 40;
  }
  y += 6;
  const totalsBoxWidth = 200;
  const totalsX = right - totalsBoxWidth;
  doc.rect(totalsX, y, totalsBoxWidth, 56).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
  doc.font('Helvetica').fontSize(10).text('Total', totalsX + 8, y + 8, { width: 120, align: 'left' });
  doc.font('Helvetica-Bold').fontSize(12).text(Number(total).toFixed(2), totalsX + 8, y + 26, { width: 120, align: 'left' });

  y += 76;
  doc.fontSize(9).fillColor('#666').text('Imprimé depuis le système Royal Palace — Antsirabe', left, y);

  doc.end();
}

async function ordersInProgressHandler(req, res) {
  const rows = await resto.ordersByTable(req.query.statut || 'EN_COURS');
  return ok(res, rows);
}

async function restaurantStockHandler(req, res) {
  await stock.ensureStockSchema();
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const hasLocation = Number.isInteger(locationId) && locationId > 0;
  const stockJoin = hasLocation
    ? 'LEFT JOIN stocks s ON s.product_id = p.id AND s.location_id = ? JOIN stock_locations sl ON sl.id = ?'
    : 'JOIN stocks s ON s.product_id = p.id JOIN stock_locations sl ON sl.id = s.location_id';
  const sourceModule = req.query.type_produit === 'CONSOMMABLE' ? 'RESTAURANT_EXTRA' : 'RESTAURANT';
  const stockParams = hasLocation ? [locationId, locationId] : [];
  const [rows] = await pool.query(
    `SELECT s.id, s.seuil_minimum, p.id AS product_id, sl.id AS location_id, COALESCE(s.quantite, 0) AS quantite,
            p.nom AS product_nom, p.unite, p.code, p.type_produit,
            p.prix_achat, p.prix_vente, p.category_id, p.subcategory_id,
            c.nom AS category_nom, sc.nom AS subcategory_nom,
            p.portion_size, p.portion_unite,
            sl.nom AS location_nom
     FROM products p
     ${stockJoin}
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN subcategories sc ON sc.id = p.subcategory_id
     WHERE p.actif = 1 AND p.source_module = ?${req.query.type_produit ? ' AND p.type_produit = ?' : ''}
     ORDER BY p.nom ASC`,
    [...stockParams, sourceModule, ...(req.query.type_produit ? [req.query.type_produit] : [])]
  );
  return ok(res, rows);
}

async function restaurantStockLocationsHandler(req, res) {
  await stock.ensureStockSchema();
  return ok(res, await stock.StockLocations.findAll({ orderBy: '`nom` ASC' }));
}

async function restaurantStockMovementsHandler(req, res) {
  await stock.ensureStockSchema();
  const stockType = String(req.query.type_produit || 'MATIERE_PREMIERE');
  if (!['MATIERE_PREMIERE', 'CONSOMMABLE'].includes(stockType)) {
    throw ApiError.badRequest('type_produit doit être MATIERE_PREMIERE ou CONSOMMABLE');
  }
  const conditions = ['p.source_module = ?', 'p.type_produit = ?'];
  const values = [stockType === 'CONSOMMABLE' ? 'RESTAURANT_EXTRA' : 'RESTAURANT', stockType];
  const search = String(req.query.q || '').trim();
  if (search) {
    conditions.push('p.nom LIKE ?');
    values.push(`%${search}%`);
  }
  if (req.query.type) {
    if (!['ENTREE', 'SORTIE'].includes(req.query.type)) {
      throw ApiError.badRequest('type doit être ENTREE ou SORTIE');
    }
    conditions.push('m.type_mouvement = ?');
    values.push(req.query.type);
  }
  if (req.query.location_id) {
    const locationId = Number(req.query.location_id);
    if (!Number.isInteger(locationId) || locationId <= 0) {
      throw ApiError.badRequest('location_id invalide');
    }
    conditions.push('m.location_id = ?');
    values.push(locationId);
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const whereSql = `WHERE ${conditions.join(' AND ')}`;
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM stock_movements m
     JOIN products p ON p.id = m.product_id
     ${whereSql}`,
    values
  );
  const [rows] = await pool.query(
    `SELECT movement_rows.*,
            movement_rows.stock_after_calculated -
              CASE
                WHEN movement_rows.type_mouvement = 'SORTIE' THEN -movement_rows.quantite
                ELSE movement_rows.quantite
              END AS stock_before
     FROM (
       SELECT m.*, p.nom AS product_nom, p.unite, sl.nom AS location_nom,
              u.nom AS user_nom,
              COALESCE(
                m.stock_after,
                COALESCE(s.quantite, 0) - COALESCE((
                  SELECT SUM(CASE WHEN newer.type_mouvement = 'SORTIE' THEN -newer.quantite ELSE newer.quantite END)
                  FROM stock_movements newer
                  WHERE newer.product_id = m.product_id
                    AND newer.location_id = m.location_id
                    AND (newer.created_at > m.created_at OR (newer.created_at = m.created_at AND newer.id > m.id))
                ), 0)
              ) AS stock_after_calculated
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN stock_locations sl ON sl.id = m.location_id
       LEFT JOIN stocks s ON s.product_id = m.product_id AND s.location_id = m.location_id
       LEFT JOIN users u ON u.id_admin = m.user_id
       ${whereSql}
     ) movement_rows
     ORDER BY movement_rows.created_at DESC, movement_rows.id DESC
     LIMIT ? OFFSET ?`,
    [...values, limit, offset]
  );
  return ok(res, rows, { total: Number(total), limit, offset });
}

async function adjustRestaurantStockHandler(req, res) {
  await stock.ensureStockSchema();
  const { product_id, location_id, type_mouvement, quantite, source_module, reference_id, motif } = req.body || {};
  const quantity = Number(quantite);
  if (!product_id || !location_id || !['ENTREE', 'SORTIE'].includes(type_mouvement) || !Number.isFinite(quantity) || quantity <= 0) {
    throw ApiError.badRequest('product_id, location_id, type_mouvement et quantite positive sont requis');
  }

  await stock.recordMovement({
    productId: product_id,
    locationId: location_id,
    type: type_mouvement,
    quantite: quantity,
    sourceModule: source_module || 'INVENTAIRE',
    referenceId: reference_id,
    motif: String(motif || (type_mouvement === 'ENTREE' ? 'Approvisionnement manuel' : 'Sortie manuelle')).trim().slice(0, 255),
    userId: req.user?.id_admin || req.user?.id,
    allowNegative: false,
  });
  const [rows] = await pool.query(
    'SELECT quantite FROM stocks WHERE product_id = ? AND location_id = ?',
    [product_id, location_id]
  );
  return ok(res, { newQty: Number(rows[0].quantite) });
}

async function removeRestaurantStockHandler(req, res) {
  await stock.ensureStockSchema();
  const { id } = req.query || {};
  const productId = req.query && req.query.product_id ? Number(req.query.product_id) : null;
  const locationId = req.query && req.query.location_id ? Number(req.query.location_id) : null;

  if (!id && (!productId || !locationId)) {
    throw ApiError.badRequest('id ou product_id+location_id requis');
  }

  await withTransaction(async (conn) => {
    const where = id ? 'id = ?' : 'product_id = ? AND location_id = ?';
    const params = id ? [id] : [productId, locationId];
    const [[stockRow]] = await conn.query(`SELECT * FROM stocks WHERE ${where} FOR UPDATE`, params);
    if (!stockRow) throw ApiError.notFound('Ligne de stock introuvable');

    const remaining = Number(stockRow.quantite || 0);
    if (remaining > 0) {
      await stock.recordMovement({
        productId: stockRow.product_id,
        locationId: stockRow.location_id,
        type: 'SORTIE',
        quantite: remaining,
        sourceModule: 'INVENTAIRE',
        motif: 'Suppression de la ligne de stock',
        userId: req.user?.id_admin || req.user?.id,
        conn,
      });
    }
    await conn.query('DELETE FROM stocks WHERE id = ?', [stockRow.id]);
  });

  return noContent(res);
}

async function getRestaurantPurchasesHandler(req, res) {
  const [rows] = await pool.query(
    `SELECT pu.id, pu.supplier_id, pu.montant_total, pu.statut, s.nom AS supplier_nom
     FROM purchases pu
     LEFT JOIN suppliers s ON s.id = pu.supplier_id
     ORDER BY pu.id DESC`
  );
  return ok(res, rows);
}

async function getRestaurantPurchaseByIdHandler(req, res) {
  const { id } = req.params;
  const [[purchase]] = await pool.query(
    `SELECT pu.id, pu.supplier_id, pu.montant_total, pu.statut, s.nom AS supplier_nom
     FROM purchases pu
     LEFT JOIN suppliers s ON s.id = pu.supplier_id
     WHERE pu.id = ?`,
    [id]
  );

  if (!purchase) {
    throw ApiError.notFound(`Achat #${id} introuvable`);
  }

  const [items] = await pool.query(
    `SELECT pi.id, pi.purchase_id, pi.product_id, pi.quantite, pi.prix_unitaire,
            p.nom AS product_nom, p.unite
     FROM purchase_items pi
     JOIN products p ON p.id = pi.product_id
     WHERE pi.purchase_id = ?`,
    [id]
  );

  return ok(res, { ...purchase, items });
}

async function createRestaurantPurchaseHandler(req, res) {
  await stock.ensureStockSchema();
  const { supplier_id, items } = req.body || {};
  if (!supplier_id || !Array.isArray(items) || !items.length) {
    throw ApiError.badRequest('supplier_id et au moins une ligne d’achat sont requis');
  }
  for (const item of items) {
    if (!item.product_id || !item.location_id || Number(item.quantite) <= 0 || Number(item.prix_unitaire) < 0) {
      throw ApiError.badRequest('Chaque ligne exige product_id, location_id, quantite et prix_unitaire valides');
    }
  }

  const purchase = await withTransaction(async (conn) => {
    const [[supplier]] = await conn.query('SELECT nom FROM suppliers WHERE id = ? LIMIT 1', [supplier_id]);
    const total = items.reduce((sum, item) => sum + Number(item.quantite) * Number(item.prix_unitaire), 0);
    const [result] = await conn.query(
      "INSERT INTO purchases (supplier_id, montant_total, statut) VALUES (?, ?, 'RECU')",
      [supplier_id, total]
    );
    const purchaseId = result.insertId;

    for (const item of items) {
      const quantity = Number(item.quantite);
      await conn.query(
        'INSERT INTO purchase_items (purchase_id, product_id, quantite, prix_unitaire) VALUES (?, ?, ?, ?)',
        [purchaseId, item.product_id, quantity, Number(item.prix_unitaire)]
      );
      await stock.recordMovement({
        productId: item.product_id,
        locationId: item.location_id,
        type: 'ENTREE',
        quantite: quantity,
        sourceModule: 'ACHAT',
        referenceId: purchaseId,
        motif: `Approvisionnement par achat #${purchaseId}${supplier?.nom ? ` auprès de ${supplier.nom}` : ''}`,
        userId: req.user?.id_admin || req.user?.id,
        conn,
      });
    }

    if (total > 0) {
      await conn.query(
        `INSERT INTO financial_transactions (module, type_flux, montant, reference_id, description, created_at)
         VALUES ('RESTAURANT', 'SORTIE', ?, ?, ?, NOW())`,
        [total, purchaseId, `Achat stock restaurant #${purchaseId}`]
      );
    }

    const [[createdPurchase]] = await conn.query(
      `SELECT pu.*, s.nom AS supplier_nom FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`,
      [purchaseId]
    );
    return createdPurchase;
  });

  return created(res, purchase);
}

async function menuHandler(req, res) {
  await stock.ensureStockSchema();
  const [rows] = await pool.query(
    `SELECT p.*, c.nom AS category_nom 
     FROM products p 
     LEFT JOIN categories c ON c.id = p.category_id 
    WHERE p.actif = 1 AND p.type_produit = 'PRODUIT_FINI' AND p.source_module = 'RESTAURANT'
     ORDER BY c.nom, p.nom`
  );
  return ok(res, rows);
}

async function updateOrderStatusHandler(req, res) {
  console.debug('[restaurant] updateOrderStatusHandler params:', req.params, 'body:', JSON.stringify(req.body));
  const { statut } = req.body;
  if (!statut) throw ApiError.badRequest('statut est requis');

  const [result] = await pool.query(
    'UPDATE orders SET statut = ? WHERE id = ?',
    [statut, req.params.id]
  );
  if (result.affectedRows === 0) throw ApiError.notFound(`Commande #${req.params.id} introuvable`);

  const [[order]] = await pool.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  return ok(res, order);
}

async function openCashierHandler(req, res) {
  const { nom, user_id, fond_initial } = req.body;
  if (!nom || !user_id || fond_initial === undefined) {
    throw ApiError.badRequest('nom, user_id et fond_initial sont requis');
  }

  const [cashierResult] = await pool.query(
    'INSERT INTO restaurant_cashiers (nom, statut) VALUES (?, "OUVERT")',
    [nom]
  );
  const cashierId = cashierResult.insertId;

  const [sessionResult] = await pool.query(
    'INSERT INTO restaurant_sessions (cashier_id, user_id, fond_initial, ouverture_at) VALUES (?, ?, ?, NOW())',
    [cashierId, user_id, fond_initial]
  );

  return created(res, { cashier_id: cashierId, session_id: sessionResult.insertId });
}

async function closeCashierHandler(req, res) {
  const { session_id, fond_final } = req.body;
  if (!session_id || fond_final === undefined) {
    throw ApiError.badRequest('session_id et fond_final sont requis');
  }

  const [result] = await pool.query(
    'UPDATE restaurant_sessions SET fond_final = ?, fermeture_at = NOW() WHERE id = ? AND fermeture_at IS NULL',
    [fond_final, session_id]
  );
  if (result.affectedRows === 0) throw ApiError.notFound('Session non trouvée ou déjà fermée');

  await pool.query(
    'UPDATE restaurant_cashiers SET statut = "FERME" WHERE id = (SELECT cashier_id FROM restaurant_sessions WHERE id = ?)',
    [session_id]
  );

  return ok(res, { message: 'Session fermée' });
}

async function cashierStatusHandler(req, res) {
  const [cashiers] = await pool.query(
    `SELECT c.*, 
            (SELECT s.id FROM restaurant_sessions s WHERE s.cashier_id = c.id AND s.fermeture_at IS NULL LIMIT 1) as current_session_id,
            (SELECT s.user_id FROM restaurant_sessions s WHERE s.cashier_id = c.id AND s.fermeture_at IS NULL LIMIT 1) as current_user_id
     FROM restaurant_cashiers c`
  );
  return ok(res, cashiers);
}

async function processPaymentHandler(req, res) {
  await resto.ensureRestaurantSchema();
  console.debug('[restaurant] processPaymentHandler body:', JSON.stringify(req.body));
  const { order_id, montant, moyen_paiement, modes_paiement, client_id } = req.body;
  if (!order_id) {
    throw ApiError.badRequest('order_id est requis');
  }

  const result = await withTransaction(async (conn) => {
    const [[orderRow]] = await conn.query(
      'SELECT id, client_id, table_id, montant_total, statut FROM orders WHERE id = ? LIMIT 1 FOR UPDATE',
      [order_id]
    );
    if (!orderRow) throw ApiError.notFound(`Commande #${order_id} introuvable`);

    const [[existingPayment]] = await conn.query(
      'SELECT id, montant FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1',
      [order_id]
    );
    if (existingPayment) {
      return { payment_id: existingPayment.id, montant: Number(existingPayment.montant || 0), alreadyPaid: true };
    }

    let orderTotal = Number(orderRow.montant_total || 0);
    if (!Number.isFinite(orderTotal) || orderTotal <= 0) {
      const [[itemsTotal]] = await conn.query(
        `SELECT COALESCE((SELECT SUM(quantite * prix_unitaire) FROM order_items WHERE order_id = ?), 0)
             + COALESCE((
               SELECT SUM(parent.quantite * supplement.quantite * supplement.prix_unitaire)
               FROM restaurant_order_item_supplements supplement
               JOIN order_items parent ON parent.id = supplement.order_item_id
               WHERE parent.order_id = ?
             ), 0)
             + COALESCE((
               SELECT SUM(supplement.quantite * supplement.prix_unitaire)
               FROM restaurant_order_supplements supplement
               WHERE supplement.order_id = ?
             ), 0) AS montant_total`,
        [order_id, order_id, order_id]
      );
      orderTotal = Number(itemsTotal?.montant_total || 0);
    }
    const requestedMethods = modes_paiement === undefined
      ? [{ moyen_paiement: moyen_paiement || 'ESPECES', montant: montant ?? orderTotal }]
      : modes_paiement;
    let payment;
    try {
      payment = validateRestaurantPayment({ orderTotal, methods: requestedMethods });
    } catch (error) {
      throw ApiError.badRequest(error.message);
    }

    const finalClientId = client_id || orderRow.client_id || null;
    const paymentMethod = payment.methods.length > 1
      ? 'MULTI'
      : payment.methods[0].moyen_paiement;
    const recordedPayments = [];
    for (const method of payment.methods) {
      const [invoiceResult] = await conn.query(
        'INSERT INTO invoices (client_id, montant_total, statut) VALUES (?, ?, ?)',
        [finalClientId, method.montant, 'PAYEE']
      );
      await conn.query(
        'INSERT INTO invoice_items (invoice_id, description, montant) VALUES (?, ?, ?)',
        [invoiceResult.insertId, `Paiement commande restaurant #${order_id} - ${method.moyen_paiement}`, method.montant]
      );
      const [paymentResult] = await conn.query(
        'INSERT INTO payments (order_id, invoice_id, montant, moyen_paiement, client_id, date_paiement, details) VALUES (?, ?, ?, ?, ?, NOW(), ?)',
        [
          order_id,
          invoiceResult.insertId,
          method.montant,
          method.moyen_paiement,
          finalClientId,
          JSON.stringify({ modes_paiement: [method] }),
        ]
      );
      recordedPayments.push({
        payment_id: paymentResult.insertId,
        invoice_id: invoiceResult.insertId,
        montant: method.montant,
        moyen_paiement: method.moyen_paiement,
      });
    }
    await conn.query('UPDATE orders SET statut = "PAYEE" WHERE id = ?', [order_id]);

    if (orderRow.table_id) {
      await conn.query('UPDATE tables_restaurant SET statut = "LIBRE" WHERE id = ?', [orderRow.table_id]);
    }

    for (const method of payment.methods) {
      await conn.query(
        `INSERT INTO financial_transactions
           (client_id, module, type_flux, montant, moyen_paiement, reference_id, description, statut_sync, created_at)
         VALUES (?, 'RESTAURANT', 'ENTREE', ?, ?, ?, ?, 'SYNCED', NOW())`,
        [
          finalClientId,
          method.montant,
          method.moyen_paiement,
          order_id,
          `Paiement commande restaurant #${order_id}${payment.methods.length > 1 ? ` (${method.moyen_paiement})` : ''}`,
        ]
      );
    }
    return {
      payment_id: recordedPayments[0].payment_id,
      invoice_id: recordedPayments[0].invoice_id,
      montant: payment.amount,
      moyen_paiement: paymentMethod,
      modes_paiement: payment.methods,
      payments: recordedPayments,
      alreadyPaid: false,
    };
  });

  return created(res, result);
}

async function billToRoomHandler(req, res) {
  const { order_id, room_id } = req.body;
  if (!order_id || !room_id) {
    throw ApiError.badRequest('order_id et room_id sont requis');
  }

  const [result] = await pool.query(
    `INSERT INTO invoices (client_id, montant_total, statut) VALUES (
      (SELECT r.client_id FROM stays s JOIN reservations r ON r.id = s.reservation_id WHERE r.room_id = ? AND s.checkout_at IS NULL LIMIT 1),
      (SELECT montant_total FROM orders WHERE id = ?),
      "EMISE"
    )`,
    [room_id, order_id]
  );

  await pool.query(
    'UPDATE orders SET statut = "FACTURE" WHERE id = ?',
    [order_id]
  );

  return created(res, { invoice_id: result.insertId });
}

async function statsHandler(req, res) {
  const { date_debut, date_fin } = req.query;
  if (!date_debut || !date_fin) {
    throw ApiError.badRequest('date_debut et date_fin sont requis');
  }

  const [[ordersStats]] = await pool.query(
    `SELECT COUNT(*) as total_orders, SUM(montant_total) as total_revenue
     FROM orders
     WHERE created_at BETWEEN ? AND ?`,
    [date_debut, date_fin]
  );

  const [[paymentsStats]] = await pool.query(
    `SELECT COUNT(*) as total_payments, SUM(montant) as total_collected 
     FROM payments 
     WHERE date_paiement BETWEEN ? AND ?`,
    [date_debut, date_fin]
  );

  return ok(res, {
    orders: ordersStats,
    payments: paymentsStats
  });
}

async function historyTotalHandler(req, res) {
  await resto.ensureRestaurantSchema();
  const { date_debut, date_fin } = req.query;
  if (!date_debut || !date_fin) {
    throw ApiError.badRequest('date_debut et date_fin sont requis');
  }

  const [[history]] = await pool.query(
    `SELECT COUNT(*) AS total_payments, COALESCE(SUM(p.montant), 0) AS total_collected
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     WHERE o.source_module = 'RESTAURANT'
       AND p.date_paiement >= ?
       AND p.date_paiement < DATE_ADD(?, INTERVAL 1 DAY)`,
    [`${date_debut} 00:00:00`, date_fin]
  );

  const [paymentRows] = await pool.query(
    `SELECT p.id AS payment_id, p.invoice_id, p.date_paiement, p.montant, p.moyen_paiement, p.details,
            o.id AS order_id, o.montant_total AS order_total, o.created_at AS order_date,
            o.client_id, c.nom AS client_nom, c.prenom AS client_prenom,
            o.location_type, o.special_person_name, o.notes, t.numero AS table_numero,
            oi.id AS item_id, oi.quantite, oi.prix_unitaire,
            oi.product_nom, oi.category_nom
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     LEFT JOIN tables_restaurant t ON t.id = o.table_id
     LEFT JOIN clients c ON c.id = o.client_id
     LEFT JOIN (
       SELECT item.order_id, item.id, item.quantite, item.prix_unitaire,
              CONVERT(product.nom USING utf8mb4) COLLATE utf8mb4_general_ci AS product_nom,
              CONVERT(category.nom USING utf8mb4) COLLATE utf8mb4_general_ci AS category_nom
       FROM order_items item
       LEFT JOIN products product ON product.id = item.product_id
       LEFT JOIN categories category ON category.id = product.category_id
       UNION ALL
       SELECT parent.order_id,
              CONVERT(CONCAT('S-', supplement.id) USING utf8mb4) COLLATE utf8mb4_general_ci AS id,
              parent.quantite * supplement.quantite AS quantite,
              supplement.prix_unitaire,
              CONVERT(CONCAT('Supplément : ', CONVERT(supplement.nom USING utf8mb4)) USING utf8mb4) COLLATE utf8mb4_general_ci AS product_nom,
              CONVERT('Suppléments' USING utf8mb4) COLLATE utf8mb4_general_ci AS category_nom
       FROM restaurant_order_item_supplements supplement
       JOIN order_items parent ON parent.id = supplement.order_item_id
       UNION ALL
       SELECT supplement.order_id,
              CONVERT(CONCAT('OS-', supplement.id) USING utf8mb4) COLLATE utf8mb4_general_ci AS id,
              supplement.quantite, supplement.prix_unitaire,
              CONVERT(CONCAT('Supplément : ', CONVERT(supplement.nom USING utf8mb4)) USING utf8mb4) COLLATE utf8mb4_general_ci AS product_nom,
              CONVERT('Suppléments' USING utf8mb4) COLLATE utf8mb4_general_ci AS category_nom
       FROM restaurant_order_supplements supplement
     ) oi ON oi.order_id = o.id
     WHERE o.source_module = 'RESTAURANT'
       AND p.date_paiement >= ?
       AND p.date_paiement < DATE_ADD(?, INTERVAL 1 DAY)
     ORDER BY p.date_paiement DESC, p.id DESC, oi.id`,
    [`${date_debut} 00:00:00`, date_fin]
  );
  const [hotelBreakfastRows] = await pool.query(
    `SELECT r.id AS reservation_id, r.pdj_article_nom AS article,
            r.pdj_tarif AS prix_unitaire, rm.numero AS chambre,
            GREATEST(r.date_arrivee, ?) AS date_debut_service,
            LEAST(r.date_depart, DATE_ADD(?, INTERVAL 1 DAY)) AS date_fin_service,
            GREATEST(0, DATEDIFF(
              LEAST(r.date_depart, DATE_ADD(?, INTERVAL 1 DAY)),
              GREATEST(r.date_arrivee, ?)
            )) AS quantite
       FROM reservations r
       LEFT JOIN rooms rm ON rm.id = r.room_id
      WHERE r.formule_repas <> 'SANS_PENSION'
        AND r.pdj_tarif > 0
        AND r.date_arrivee < DATE_ADD(?, INTERVAL 1 DAY)
        AND r.date_depart > ?
        AND r.statut NOT IN ('ANNULEE', 'NO_SHOW')
      ORDER BY date_debut_service, r.id`,
    [date_debut, date_fin, date_fin, date_debut, date_fin, date_debut]
  );
  const paymentById = new Map();
  for (const row of paymentRows) {
    let payment = paymentById.get(row.payment_id);
    if (!payment) {
      let details = row.details;
      if (typeof details === 'string') {
        try {
          details = JSON.parse(details);
        } catch (error) {
          console.warn(`[restaurant] Détails JSON invalides pour le paiement #${row.payment_id}; utilisation du mode de paiement enregistré.`);
          details = null;
        }
      }
      const modesPaiement = Array.isArray(details?.modes_paiement)
        ? details.modes_paiement
        : (row.moyen_paiement && row.moyen_paiement !== 'MULTI'
          ? [{ moyen_paiement: row.moyen_paiement, montant: Number(row.montant || 0) }]
          : []);
      payment = {
        payment_id: row.payment_id,
        invoice_id: row.invoice_id,
        order_id: row.order_id,
        order_total: Number(row.order_total || 0),
        order_date: row.order_date,
        client_id: row.client_id,
        client_nom: row.client_nom,
        client_prenom: row.client_prenom,
        location_type: row.location_type,
        special_person_name: row.special_person_name,
        notes: row.notes,
        date_paiement: row.date_paiement,
        montant: Number(row.montant || 0),
        moyen_paiement: row.moyen_paiement,
        modes_paiement: modesPaiement,
        table_numero: row.table_numero,
        items: [],
      };
      paymentById.set(row.payment_id, payment);
    }
    if (row.item_id !== null) {
      payment.items.push({
        id: row.item_id,
        quantite: Number(row.quantite || 0),
        prix_unitaire: Number(row.prix_unitaire || 0),
        product_nom: row.product_nom || `Article #${row.item_id}`,
        category_nom: row.category_nom,
      });
    }
  }

  const hotelBreakfastTotal = hotelBreakfastRows.reduce(
    (sum, row) => sum + Number(row.prix_unitaire || 0) * Number(row.quantite || 0), 0
  );
  const hotelBreakfastOrders = hotelBreakfastRows
    .filter((row) => Number(row.quantite || 0) > 0)
    .map((row) => ({
      payment_id: `HEBERGEMENT-${row.reservation_id}`,
      order_id: null,
      reservation_id: Number(row.reservation_id),
      origine: 'HEBERGEMENT',
      date_paiement: row.date_debut_service,
      montant: Number(row.prix_unitaire || 0) * Number(row.quantite || 0),
      moyen_paiement: null,
      table_numero: null,
      chambre: row.chambre,
      date_fin_service: row.date_fin_service,
      items: [{
        id: `HEBERGEMENT-${row.reservation_id}`,
        quantite: Number(row.quantite || 0),
        prix_unitaire: Number(row.prix_unitaire || 0),
        product_nom: row.article || 'Petit-déjeuner continental',
        category_nom: 'Hôtel / Hébergement',
      }],
    }));
  const restaurantCollected = Number(history.total_collected || 0);
  const historyEntries = [...Array.from(paymentById.values()), ...hotelBreakfastOrders]
    .sort((left, right) => new Date(right.date_paiement).getTime() - new Date(left.date_paiement).getTime());

  return ok(res, {
    total_payments: Number(history.total_payments || 0) + hotelBreakfastOrders.length,
    restaurant_collected: restaurantCollected,
    hotel_breakfast_total: hotelBreakfastTotal,
    total_collected: restaurantCollected + hotelBreakfastTotal,
    paid_orders: historyEntries,
  });
}

async function closeAllRestaurantOrdersHandler(req, res) {
  const { order_ids } = req.body || {};
  if (order_ids !== undefined && !Array.isArray(order_ids)) {
    throw ApiError.badRequest('order_ids doit être un tableau');
  }
  const result = await resto.closeAllRestaurantOrders(order_ids || []);
  return ok(res, result);
}

const listRestaurantPurchasesHandler = getRestaurantPurchasesHandler;
const restaurantPurchaseDetailHandler = getRestaurantPurchaseByIdHandler;

module.exports = {
  getRestaurantReportHandler, getHotelBreakfastReportHandler, saveRestaurantReportHandler,
  listConferenceBookingsHandler, createConferenceBookingHandler,
  getProductHistoryHandler,
  tablesCrud, ordersCrud, orderItemsCrud, cashiersCrud, sessionsCrud, productsCrud,
  createOrderHandler, updateOrderHandler, normalizeRestaurantOrderItems, isAccompanimentCategory, validateOfferedOrderItems, orderDetailHandler, orderInvoiceHandler, ordersInProgressHandler,
  orderInvoicePdfHandler, closeAllRestaurantOrdersHandler,
  restaurantStockHandler, restaurantStockLocationsHandler, restaurantStockMovementsHandler,
  adjustRestaurantStockHandler, removeRestaurantStockHandler,
  getRestaurantPurchasesHandler, getRestaurantPurchaseByIdHandler,
  listRestaurantPurchasesHandler, restaurantPurchaseDetailHandler, createRestaurantPurchaseHandler,
  menuHandler, updateOrderStatusHandler, historyTotalHandler, restaurantSalesQuantitiesHandler, openCashierHandler, closeCashierHandler,
  cashierStatusHandler, processPaymentHandler, billToRoomHandler, statsHandler,
};
