// models/restaurantProductHistory.model.js
const { pool } = require('../config/db');

/**
 * Récupère l'historique des produits vendus (commandes payées) entre deux dates.
 * Se base sur orders + order_items (statut = 'PAYEE') pour ne compter que le vendu réel.
 */
async function getProductHistory({ dateFrom, dateTo, productName } = {}) {
  const productParams = [];
  const productConditions = [
    "o.source_module = 'RESTAURANT'",
    "o.statut IN ('PAYEE', 'PAYE')",
  ];
  const supplementParams = [];
  const supplementConditions = [
    "o.source_module = 'RESTAURANT'",
    "o.statut IN ('PAYEE', 'PAYE')",
  ];

  if (dateFrom) {
    productConditions.push('DATE(o.created_at) >= ?');
    supplementConditions.push('DATE(o.created_at) >= ?');
    productParams.push(dateFrom);
    supplementParams.push(dateFrom);
  }
  if (dateTo) {
    productConditions.push('DATE(o.created_at) <= ?');
    supplementConditions.push('DATE(o.created_at) <= ?');
    productParams.push(dateTo);
    supplementParams.push(dateTo);
  }
  if (productName && String(productName).trim()) {
    productConditions.push('p.nom LIKE ?');
    supplementConditions.push('supplement.nom LIKE ?');
    productParams.push(`%${String(productName).trim()}%`);
    supplementParams.push(`%${String(productName).trim()}%`);
  }

  const sql = `
    SELECT * FROM (
      SELECT
        DATE(o.created_at) AS date_vente,
        oi.product_id AS product_id,
        CONVERT(COALESCE(p.nom, CONCAT('Produit #', oi.product_id)) USING utf8mb4) COLLATE utf8mb4_general_ci AS produit,
        CONVERT(COALESCE(c.nom, 'Autre') USING utf8mb4) COLLATE utf8mb4_general_ci AS categorie,
        SUM(oi.quantite) AS quantite_totale,
        SUM(oi.quantite * oi.prix_unitaire) AS montant_total,
        COUNT(DISTINCT o.id) AS nb_commandes
      FROM order_items oi
      INNER JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${productConditions.join(' AND ')}
      GROUP BY DATE(o.created_at), oi.product_id, p.nom, c.nom
      UNION ALL
      SELECT
        DATE(o.created_at) AS date_vente,
        0 AS product_id,
        CONVERT(CONCAT('Supplément : ', supplement.nom) USING utf8mb4) COLLATE utf8mb4_general_ci AS produit,
        CONVERT('Suppléments' USING utf8mb4) COLLATE utf8mb4_general_ci AS categorie,
        SUM(oi.quantite * supplement.quantite) AS quantite_totale,
        SUM(oi.quantite * supplement.quantite * supplement.prix_unitaire) AS montant_total,
        COUNT(DISTINCT o.id) AS nb_commandes
      FROM restaurant_order_item_supplements supplement
      INNER JOIN order_items oi ON oi.id = supplement.order_item_id
      INNER JOIN orders o ON o.id = oi.order_id
      WHERE ${supplementConditions.join(' AND ')}
      GROUP BY DATE(o.created_at), supplement.nom
      UNION ALL
      SELECT
        DATE(o.created_at) AS date_vente,
        0 AS product_id,
        CONVERT(CONCAT('Supplément : ', supplement.nom) USING utf8mb4) COLLATE utf8mb4_general_ci AS produit,
        CONVERT('Suppléments' USING utf8mb4) COLLATE utf8mb4_general_ci AS categorie,
        SUM(supplement.quantite) AS quantite_totale,
        SUM(supplement.quantite * supplement.prix_unitaire) AS montant_total,
        COUNT(DISTINCT o.id) AS nb_commandes
      FROM restaurant_order_supplements supplement
      INNER JOIN orders o ON o.id = supplement.order_id
      WHERE ${supplementConditions.join(' AND ')}
      GROUP BY DATE(o.created_at), supplement.nom
    ) sales
    ORDER BY date_vente DESC, quantite_totale DESC
  `;

  const [rows] = await pool.query(sql, [...productParams, ...supplementParams, ...supplementParams]);

  return rows.map((row) => ({
    date_vente: row.date_vente instanceof Date
      ? row.date_vente.toISOString().slice(0, 10)
      : String(row.date_vente).slice(0, 10),
    product_id: Number(row.product_id),
    produit: row.produit,
    categorie: row.categorie,
    quantite_totale: Number(row.quantite_totale || 0),
    montant_total: Number(row.montant_total || 0),
    nb_commandes: Number(row.nb_commandes || 0),
  }));
}

module.exports = { getProductHistory };