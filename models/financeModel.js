// models/financeModel.js
const { pool, withTransaction } = require('../config/db');
const { createCrudModel } = require('./crudFactory');

const Invoices = createCrudModel({
  table: 'invoices', pk: 'id',
  fields: ['client_id', 'montant_total', 'statut'],
  sortable: ['id', 'montant_total', 'statut'],
});

const InvoiceItems = createCrudModel({
  table: 'invoice_items', pk: 'id',
  fields: ['invoice_id', 'description', 'montant'],
  sortable: ['id'],
});

const Payments = createCrudModel({
  table: 'payments', pk: 'id',
  fields: ['client_id', 'invoice_id', 'montant', 'moyen_paiement'],
  sortable: ['id', 'montant'],
});

const FinancialTransactions = createCrudModel({
  table: 'financial_transactions', pk: 'id',
  fields: ['client_id', 'module', 'type_flux', 'montant', 'moyen_paiement', 'reference_id', 'description', 'created_at'],
  sortable: ['id', 'created_at', 'module', 'montant'],
});

async function findFinancialTransactionsWithDetails(options = {}) {
  const { whereSql = '', whereValues = [], orderBy = '`id` DESC', limit, offset } = options;
  let sql = `SELECT ft.*, r.pdj_inclus, r.moyen_paiement AS reservation_moyen_paiement,
                    c.nom AS reservation_client_nom, c.prenom AS reservation_client_prenom,
                    room.numero AS reservation_room_numero
               FROM financial_transactions ft
               LEFT JOIN reservations r
                 ON UPPER(ft.module) IN ('HOTEL', 'HEBERGEMENT')
                AND r.id = ft.reference_id
                AND ft.ref_flux_global LIKE '%RESERVATION-%'
               LEFT JOIN clients c ON c.id = r.client_id
               LEFT JOIN rooms room ON room.id = r.room_id`;
  const filters = ["(COALESCE(ft.ref_flux_global, '') NOT LIKE '%RESERVATION-%' OR r.id IS NOT NULL)"];
  if (whereSql) filters.push(whereSql.replace(/^WHERE\s*/i, ''));
  sql += ` WHERE ${filters.join(' AND ')}`;
  sql += ` ORDER BY ${orderBy}`;
  const values = [...whereValues];
  if (limit !== undefined) {
    sql += ' LIMIT ? OFFSET ?';
    values.push(limit, offset || 0);
  }
  const [rows] = await pool.query(sql, values);
  return rows;
}

// --- Départements / modules suivis par le reporting financier -------------

const DEPARTMENTS = ['hebergement', 'hotel', 'restaurant', 'bar', 'spa'];

function normaliseModule(value) {
  const key = String(value || '').trim().toLowerCase();
  if (key.includes('restaurant')) return 'restaurant';
  if (key.includes('bar')) return 'bar';
  if (key === 'spa' || key.includes('piscine')) return 'spa';
  if (key.includes('hotel') || key.includes('hôtel')) return 'hotel';
  if (key.includes('hebergement') || key.includes('hébergement')) return 'hebergement';
  return null;
}

// --- Logique métier -------------------------------------------------------

// Crée une facture + ses lignes ; le montant_total est recalculé à partir des lignes.
async function createInvoiceWithItems({ clientId, items }) {
  return withTransaction(async (conn) => {
    const montantTotal = items.reduce((sum, it) => sum + Number(it.montant), 0);
    const [inv] = await conn.query(
      `INSERT INTO invoices (client_id, montant_total, statut) VALUES (?, ?, 'EN_ATTENTE')`,
      [clientId, montantTotal]
    );
    const invoiceId = inv.insertId;
    for (const it of items) {
      await conn.query('INSERT INTO invoice_items (invoice_id, description, montant) VALUES (?, ?, ?)', [invoiceId, it.description, it.montant]);
    }
    const [row] = await conn.query('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
    return row[0];
  });
}

// Enregistre un paiement sur une facture, et bascule le statut de la facture
// à "PAYEE" si le cumul des paiements couvre le montant total.
async function recordPayment({ clientId, invoiceId, montant, moyenPaiement }) {
  return withTransaction(async (conn) => {
    const [invRows] = await conn.query('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [invoiceId]);
    const invoice = invRows[0];
    if (!invoice) throw new Error(`Facture #${invoiceId} introuvable`);

    const [pay] = await conn.query(
      'INSERT INTO payments (client_id, invoice_id, montant, moyen_paiement) VALUES (?, ?, ?, ?)',
      [clientId, invoiceId, montant, moyenPaiement]
    );

    const [[sumRow]] = await conn.query(
      'SELECT COALESCE(SUM(montant), 0) AS total_paye FROM payments WHERE invoice_id = ?',
      [invoiceId]
    );
    const nouveauStatut = Number(sumRow.total_paye) >= Number(invoice.montant_total) ? 'PAYEE' : 'PARTIELLE';
    await conn.query('UPDATE invoices SET statut = ? WHERE id = ?', [nouveauStatut, invoiceId]);

    await conn.query(
      `INSERT INTO financial_transactions (client_id, module, type_flux, montant, reference_id, description, created_at)
       VALUES (?, 'FACTURATION', 'ENTREE', ?, ?, ?, NOW())`,
      [clientId, montant, invoiceId, `Paiement facture #${invoiceId}`]
    );

    const [row] = await conn.query('SELECT * FROM payments WHERE id = ?', [pay.insertId]);
    return { payment: row[0], invoiceStatus: nouveauStatut };
  });
}

async function invoiceWithItemsAndPayments(invoiceId) {
  const [invRows] = await pool.query('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
  if (!invRows[0]) return null;
  const [items] = await pool.query('SELECT * FROM invoice_items WHERE invoice_id = ?', [invoiceId]);
  const [payments] = await pool.query('SELECT * FROM payments WHERE invoice_id = ?', [invoiceId]);
  return { ...invRows[0], items, payments };
}

// Relevé consolidé multi-module pour un client (vision 360°, tous modules confondus)
async function clientFinancialStatement(clientId) {
  const [rows] = await pool.query(
    `SELECT module, type_flux, montant, reference_id, description, created_at
     FROM financial_transactions WHERE client_id = ? ORDER BY created_at DESC`,
    [clientId]
  );
  return rows;
}

// Les revenus et les sorties proviennent des opérations financières. La valeur
// du stock restant est une mesure distincte et ne réduit pas le solde.
async function financialSummary() {
  const modules = new Map([
    ['hebergement', { module: 'hebergement', entrees: 0, sorties: 0, valeurStock: 0 }],
    ['hotel', { module: 'hotel', entrees: 0, sorties: 0, valeurStock: 0 }],
    ['restaurant', { module: 'restaurant', entrees: 0, sorties: 0, valeurStock: 0 }],
    ['bar', { module: 'bar', entrees: 0, sorties: 0, valeurStock: 0 }],
    ['spa', { module: 'spa', entrees: 0, sorties: 0, valeurStock: 0 }],
  ]);
  const add = (module, field, amount) => {
    const key = normaliseModule(module);
    if (!key) return;
    const summary = modules.get(key);
    summary[field] += Number(amount) || 0;
  };

  const [restaurantTransactions] = await pool.query(
    `SELECT type_flux, COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) = 'RESTAURANT'
       AND (
         UPPER(COALESCE(type_flux, '')) LIKE 'SORTIE%'
         OR (
           UPPER(COALESCE(type_flux, '')) LIKE 'ENTREE%'
           AND UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
         )
       )
     GROUP BY type_flux`
  );
  restaurantTransactions.forEach((row) => {
    const flux = String(row.type_flux || '').toUpperCase();
    if (flux.startsWith('ENTREE')) add('restaurant', 'entrees', row.montant);
    else if (flux.startsWith('SORTIE')) add('restaurant', 'sorties', row.montant);
  });

  // Recover legacy Restaurant payments only when they have no matching ledger
  // entry. Order totals alone are not sufficient to prove that money was collected.
  const [unlinkedRestaurantPayments] = await pool.query(
    `SELECT COALESCE(SUM(p.montant), 0) AS montant
       FROM orders o
       INNER JOIN payments p ON p.order_id = o.id
      WHERE UPPER(COALESCE(o.source_module, '')) = 'RESTAURANT'
        AND UPPER(COALESCE(o.statut, '')) IN ('PAYEE', 'PAYE')
        AND UPPER(COALESCE(p.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
        AND NOT EXISTS (
          SELECT 1
            FROM financial_transactions ft
           WHERE UPPER(ft.module) = 'RESTAURANT'
             AND UPPER(COALESCE(ft.type_flux, '')) LIKE 'ENTREE%'
             AND ft.reference_id = o.id
        )`
  );
  add('restaurant', 'entrees', unlinkedRestaurantPayments[0]?.montant);

  // Les encaissements Hébergement et Hôtel sont enregistrés dans le grand livre.
  const [hotelTransactions] = await pool.query(
    `SELECT UPPER(module) AS module, type_flux, COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) IN ('HEBERGEMENT', 'HOTEL')
       AND (
         UPPER(COALESCE(type_flux, '')) NOT LIKE 'ENTREE%'
         OR UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
       )
       AND (COALESCE(ref_flux_global, '') NOT LIKE '%RESERVATION-%' OR EXISTS (
         SELECT 1 FROM reservations r WHERE r.id = financial_transactions.reference_id
       ))
     GROUP BY UPPER(module), type_flux`
  );
  hotelTransactions.forEach((row) => {
    const module = String(row.module).toLowerCase();
    if (String(row.type_flux || '').toUpperCase().startsWith('ENTREE')) {
      add(module, 'entrees', row.montant);
    } else if (String(row.type_flux || '').toUpperCase().startsWith('SORTIE')) {
      add(module, 'sorties', row.montant);
    }
  });

  // Same recovery for reservations already marked completed before the
  // reservation-to-finance synchronization existed.
  const [unlinkedHotelReservations] = await pool.query(
    `SELECT COALESCE(SUM(r.montant_encaisse), 0) AS montant
       FROM reservations r
      WHERE UPPER(COALESCE(r.statut, '')) = 'TERMINEE'
        AND NOT EXISTS (
          SELECT 1 FROM reservation_payments rp WHERE rp.reservation_id = r.id
        )
        AND NOT EXISTS (
          SELECT 1
            FROM financial_transactions ft
           WHERE ft.ref_flux_global IN (
             CONCAT('HOTEL-RESERVATION-', r.id),
             CONCAT('HEBERGEMENT-RESERVATION-', r.id)
           )
        )`
  );
  add('hotel', 'entrees', unlinkedHotelReservations[0]?.montant);

  // Le bar possède sa propre table de commandes dans certaines installations.
  const [[barOrdersTable]] = await pool.query("SHOW TABLES LIKE 'bar_orders'");
  if (barOrdersTable) {
    const [barOrders] = await pool.query(
      `SELECT COALESCE(SUM(montant_total), 0) AS montant
        FROM bar_orders bo
        WHERE UPPER(COALESCE(bo.statut, '')) = 'ENCAISSEE'
          AND UPPER(COALESCE(bo.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
          AND NOT EXISTS (
            SELECT 1 FROM financial_transactions ft
            WHERE UPPER(ft.module) = 'BAR'
              AND (
                ft.ref_flux_global = CONCAT('BAR-ORDER-', bo.id)
                OR ft.ref_flux_global LIKE CONCAT('BAR-ORDER-', bo.id, '-INVOICE-%')
              )
          )`
    );
    add('bar', 'entrees', barOrders[0]?.montant);
  }

  // Les ventes Bar présentes dans le grand livre sont la source de vérité
  // commune entre la caisse Bar et le résumé Finance.
  const [barTransactions] = await pool.query(
    `SELECT type_flux, COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) = 'BAR'
       AND (
         UPPER(COALESCE(type_flux, '')) LIKE 'SORTIE%'
         OR (
           UPPER(COALESCE(type_flux, '')) LIKE 'ENTREE%'
           AND UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
         )
       )
     GROUP BY type_flux`
  );
  barTransactions.forEach((row) => {
    const flux = String(row.type_flux || '').toUpperCase();
    if (flux.startsWith('ENTREE')) add('bar', 'entrees', row.montant);
    else if (flux.startsWith('SORTIE')) add('bar', 'sorties', row.montant);
  });

  // SPA (piscine) : chaque vente encaissée est inscrite au grand livre (SPA-VENTE-<id>).
  const [spaTransactions] = await pool.query(
    `SELECT type_flux, COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) = 'SPA'
       AND (
         UPPER(COALESCE(type_flux, '')) LIKE 'SORTIE%'
         OR (
           UPPER(COALESCE(type_flux, '')) LIKE 'ENTREE%'
           AND UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'OFFERT', 'CHAMBRE', 'MULTI')
         )
       )
     GROUP BY type_flux`
  );
  spaTransactions.forEach((row) => {
    const flux = String(row.type_flux || '').toUpperCase();
    if (flux.startsWith('ENTREE')) add('spa', 'entrees', row.montant);
    else if (flux.startsWith('SORTIE')) add('spa', 'sorties', row.montant);
  });

  const [stockValues] = await pool.query(
    `SELECT sl.nom AS module, COALESCE(SUM(s.quantite * COALESCE(p.prix_achat, 0)), 0) AS montant
     FROM stocks s
     JOIN products p ON p.id = s.product_id
     JOIN stock_locations sl ON sl.id = s.location_id
     GROUP BY sl.id, sl.nom`
  );
  stockValues.forEach((row) => {
    add(row.module, 'valeurStock', row.montant);
  });

  // Le stock Hébergement historique utilise ses propres tables.
  const [[hebergementStockTable]] = await pool.query("SHOW TABLES LIKE 'hebergement_stock'");
  const [[hebergementProductsTable]] = await pool.query("SHOW TABLES LIKE 'hebergement_products'");
  if (hebergementStockTable && hebergementProductsTable) {
    const [hebergementStockValues] = await pool.query(
      `SELECT COALESCE(SUM(hs.quantite * COALESCE(hp.prix, 0)), 0) AS montant
         FROM hebergement_stock hs
         JOIN hebergement_products hp ON hp.id = hs.product_id`
    );
    add('hebergement', 'valeurStock', hebergementStockValues[0]?.montant);
  }

  const moduleRows = [...modules.values()].map((row) => ({
    ...row,
    solde: row.entrees - row.sorties,
  }));
  const totalEntrees = moduleRows.reduce((sum, row) => sum + row.entrees, 0);
  const totalSorties = moduleRows.reduce((sum, row) => sum + row.sorties, 0);
  const totalValeurStock = moduleRows.reduce((sum, row) => sum + row.valeurStock, 0);
  const beneficeNet = totalEntrees - totalSorties;
  return {
    totalEntrees,
    totalSorties,
    totalValeurStock,
    beneficeNet,
    totalRevenu: totalEntrees,
    totalDepenses: totalSorties,
    soldeGlobal: beneficeNet,
    modules: moduleRows,
  };
}

// Clôture de caisse d'un module : les transactions clôturées disparaissent de la caisse
// du jour (GET /transactions les exclut par défaut) mais restent en base pour l'historique.
async function closeFinancialTransactions({ module, ids = [] }) {
  const cleanIds = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (cleanIds.length === 0) return { closed_transactions: 0 };
  const [res] = await pool.query(
    `UPDATE financial_transactions SET cloturee = 1, cloture_at = NOW()
      WHERE id IN (?) AND UPPER(COALESCE(module, '')) = ? AND (cloturee = 0 OR cloturee IS NULL)`,
    [cleanIds, module]
  );
  return { closed_transactions: res.affectedRows };
}

module.exports = {
  Invoices, InvoiceItems, Payments, FinancialTransactions,
  findFinancialTransactionsWithDetails, closeFinancialTransactions,
  createInvoiceWithItems, recordPayment, invoiceWithItemsAndPayments, clientFinancialStatement, financialSummary,
  DEPARTMENTS, normaliseModule,
};
