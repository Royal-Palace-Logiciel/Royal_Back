// models/barProductHistory.model.js
const { pool } = require('../config/db');
const { withTransaction } = require('../config/db');
const ApiError = require('../utils/ApiError');
const { ensureBarOrderTables } = require('./barOrder.model');
const { ensureBarTransactionsSchema } = require('./barTransaction.model');
const { ensureBarProductSchema } = require('./barProduct.model');

/**
 * Récupère l'historique des produits vendus (encaissés) entre deux dates.
 * Se base sur bar_transactions (statut = 'PAYEE') pour ne compter que le vendu réel.
 */
async function getProductHistory({ dateFrom, dateTo, productName } = {}) {
  const params = [];
  const conditions = ["bt.statut = 'PAYEE'"];

  if (dateFrom) {
    conditions.push('DATE(bt.created_at) >= ?');
    params.push(dateFrom);
  }
  if (dateTo) {
    conditions.push('DATE(bt.created_at) <= ?');
    params.push(dateTo);
  }
  if (productName && String(productName).trim()) {
    conditions.push('bp.nom LIKE ?');
    params.push(`%${String(productName).trim()}%`);
  }

  const sql = `
    SELECT
      DATE(bt.created_at) AS date_vente,
      bt.product_id AS product_id,
      bp.nom AS produit,
      bp.categorie AS categorie,
      SUM(bt.quantite) AS quantite_totale,
      SUM(bt.quantite * bt.prix_unitaire) AS montant_total,
      COUNT(DISTINCT bt.order_id) AS nb_commandes
    FROM bar_transactions bt
    JOIN bar_products bp ON bp.id = bt.product_id
    WHERE ${conditions.join(' AND ')}
    GROUP BY DATE(bt.created_at), bt.product_id, bp.nom, bp.categorie
    ORDER BY date_vente DESC, quantite_totale DESC
  `;

  const [rows] = await pool.query(sql, params);

  return rows.map((row) => ({
    date_vente: row.date_vente instanceof Date
      ? row.date_vente.toISOString().slice(0, 10)
      : String(row.date_vente).slice(0, 10),
    product_id: Number(row.product_id),
    produit: row.produit,
    categorie: row.categorie || 'Autre',
    quantite_totale: Number(row.quantite_totale || 0),
    montant_total: Number(row.montant_total || 0),
    nb_commandes: Number(row.nb_commandes || 0),
  }));
}

async function deleteProductHistoryGroup({ date, productId }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !Number.isInteger(Number(productId)) || Number(productId) <= 0) {
    throw ApiError.badRequest('La date ou le produit à supprimer est invalide.');
  }
  await Promise.all([ensureBarOrderTables(), ensureBarTransactionsSchema(), ensureBarProductSchema()]);

  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT bt.id, bt.order_id, bt.product_id, bt.quantite, bt.prix_unitaire, bt.created_at, bp.nom
         FROM bar_transactions bt
         JOIN bar_products bp ON bp.id = bt.product_id
        WHERE bt.statut = 'PAYEE' AND bt.product_id = ? AND DATE(bt.created_at) = ?
        FOR UPDATE`,
      [Number(productId), date]
    );
    if (!rows.length) throw ApiError.notFound('Aucune vente correspondante dans l’inventaire.');

    const orderIds = [...new Set(rows.map((row) => Number(row.order_id)).filter((id) => id > 0))];
    const quantities = rows.reduce((sum, row) => sum + Number(row.quantite || 0), 0);
    await conn.query('UPDATE bar_stock SET quantite = quantite + ? WHERE product_id = ?', [quantities, Number(productId)]);
    const transactionIds = rows.map((row) => Number(row.id));
    await conn.query('DELETE FROM bar_transactions WHERE id IN (?)', [transactionIds]);

    for (const orderId of orderIds) {
      await conn.query('DELETE FROM bar_order_items WHERE order_id = ? AND nom = ?', [orderId, rows.find((row) => Number(row.order_id) === orderId)?.nom || '']);
      const [[sumRow]] = await conn.query('SELECT COALESCE(SUM(quantite * prix), 0) AS total FROM bar_order_items WHERE order_id = ?', [orderId]);
      const remainingTotal = Number(sumRow?.total || 0);
      await conn.query('UPDATE bar_orders SET montant_total = ? WHERE id = ?', [remainingTotal, orderId]);
      if (remainingTotal > 0) {
        await conn.query("UPDATE financial_transactions SET montant = ? WHERE module = 'BAR' AND ref_flux_global = ?", [remainingTotal, `BAR-ORDER-${orderId}`]);
      } else {
        await conn.query("DELETE FROM financial_transactions WHERE module = 'BAR' AND ref_flux_global = ?", [`BAR-ORDER-${orderId}`]);
      }
    }

    const standaloneIds = rows.filter((row) => !Number(row.order_id)).map((row) => Number(row.id));
    if (standaloneIds.length) {
      await conn.query("DELETE FROM financial_transactions WHERE module = 'BAR' AND ref_flux_global IN (?)", [standaloneIds.map((id) => `BAR-TRANSACTION-${id}`)]);
    }
    return { deleted: rows.length, restored_quantity: quantities };
  });
}

module.exports = { getProductHistory, deleteProductHistoryGroup };
