// models/financeReportingModel.js
//
// Les rapports et le résumé global utilisent les mêmes écritures d'encaissement
// et de sortie. Les mouvements de stock ne sont pas des dépenses de trésorerie.

const { pool } = require('../config/db');
const { DEPARTMENTS, normaliseModule } = require('./financeModel');

function monthKey(department, year, month) {
  return `${department}|${year}|${month}`;
}

function emptyBucket(department, year, month) {
  return { department, year, month, ca: 0, charges: 0 };
}

// Agrège toutes les sources de données datées en un Map<"dept|annee|mois", {ca, charges}>
async function buildMonthlyBuckets({ year } = {}) {
  const buckets = new Map();
  const getBucket = (department, y, m) => {
    const key = monthKey(department, y, m);
    if (!buckets.has(key)) buckets.set(key, emptyBucket(department, y, m));
    return buckets.get(key);
  };

  const yearFilter = Number.isInteger(year) ? 'AND YEAR(created_at) = ?' : '';
  const yearParams = Number.isInteger(year) ? [year] : [];

  // 1) Le grand livre est la source principale pour les encaissements.
  //    CREDIT, GRATUIT et OFFERT ne représentent pas de trésorerie reçue.
  const [ledger] = await pool.query(
    `SELECT UPPER(module) AS module, type_flux, YEAR(created_at) AS annee, MONTH(created_at) AS mois,
            COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) IN ('RESTAURANT', 'HEBERGEMENT', 'HOTEL', 'BAR', 'SPA')
       AND (
         UPPER(COALESCE(type_flux, '')) LIKE 'SORTIE%'
         OR (
           UPPER(COALESCE(type_flux, '')) LIKE 'ENTREE%'
           AND UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'OFFERT', 'CHAMBRE', 'MULTI')
         )
       )
       AND created_at IS NOT NULL
       ${yearFilter}
     GROUP BY UPPER(module), type_flux, YEAR(created_at), MONTH(created_at)`,
    yearParams
  );
  ledger.forEach((row) => {
    const department = normaliseModule(row.module);
    if (!department) return;
    const flux = String(row.type_flux || '').toUpperCase();
    const bucket = getBucket(department, row.annee, row.mois);
    if (flux.startsWith('ENTREE')) {
      bucket.ca += Number(row.montant) || 0;
    } else if (flux.startsWith('SORTIE')) {
      bucket.charges += Number(row.montant) || 0;
    }
  });

  // Legacy restaurant payments without a matching ledger row.
  const [paymentColumns] = await pool.query('SHOW COLUMNS FROM payments');
  const paymentDate = paymentColumns.some((column) => column.Field === 'date_paiement')
    ? 'COALESCE(p.date_paiement, o.created_at)'
    : 'o.created_at';
  const paymentYearFilter = Number.isInteger(year) ? `AND YEAR(${paymentDate}) = ?` : '';
  const [unlinkedRestaurantPayments] = await pool.query(
    `SELECT YEAR(${paymentDate}) AS annee, MONTH(${paymentDate}) AS mois,
            COALESCE(SUM(p.montant), 0) AS montant
       FROM orders o
       INNER JOIN payments p ON p.order_id = o.id
      WHERE UPPER(COALESCE(o.source_module, '')) = 'RESTAURANT'
        AND UPPER(COALESCE(o.statut, '')) IN ('PAYEE', 'PAYE')
        AND UPPER(COALESCE(p.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
        AND ${paymentDate} IS NOT NULL
        ${paymentYearFilter}
        AND NOT EXISTS (
          SELECT 1 FROM financial_transactions ft
           WHERE UPPER(ft.module) = 'RESTAURANT'
             AND UPPER(COALESCE(ft.type_flux, '')) LIKE 'ENTREE%'
             AND ft.reference_id = o.id
        )
      GROUP BY YEAR(${paymentDate}), MONTH(${paymentDate})`,
    yearParams
  );
  unlinkedRestaurantPayments.forEach((row) => {
    getBucket('restaurant', row.annee, row.mois).ca += Number(row.montant) || 0;
  });

  // Completed legacy reservations are dated by checkout; only the amount
  // actually collected is included.
  const reservationYearFilter = Number.isInteger(year) ? 'AND YEAR(r.date_depart) = ?' : '';
  const [unlinkedHotelReservations] = await pool.query(
    `SELECT YEAR(r.date_depart) AS annee, MONTH(r.date_depart) AS mois,
            COALESCE(SUM(r.montant_encaisse), 0) AS montant
       FROM reservations r
      WHERE UPPER(COALESCE(r.statut, '')) = 'TERMINEE'
        AND r.date_depart IS NOT NULL
        ${reservationYearFilter}
        AND NOT EXISTS (
          SELECT 1 FROM reservation_payments rp WHERE rp.reservation_id = r.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM financial_transactions ft
           WHERE ft.ref_flux_global IN (
             CONCAT('HOTEL-RESERVATION-', r.id),
             CONCAT('HEBERGEMENT-RESERVATION-', r.id)
           )
        )
      GROUP BY YEAR(r.date_depart), MONTH(r.date_depart)`,
    yearParams
  );
  unlinkedHotelReservations.forEach((row) => {
    getBucket('hotel', row.annee, row.mois).ca += Number(row.montant) || 0;
  });

  const [[barOrdersTable]] = await pool.query("SHOW TABLES LIKE 'bar_orders'");
  if (barOrdersTable) {
    const barYearFilter = Number.isInteger(year) ? 'AND YEAR(bo.created_at) = ?' : '';
    const [barOrders] = await pool.query(
      `SELECT YEAR(bo.created_at) AS annee, MONTH(bo.created_at) AS mois,
              COALESCE(SUM(bo.montant_total), 0) AS montant
         FROM bar_orders bo
        WHERE UPPER(COALESCE(bo.statut, '')) = 'ENCAISSEE'
          AND UPPER(COALESCE(bo.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
          AND bo.created_at IS NOT NULL
          ${barYearFilter}
          AND NOT EXISTS (
            SELECT 1 FROM financial_transactions ft
             WHERE UPPER(ft.module) = 'BAR'
               AND (
                 ft.ref_flux_global = CONCAT('BAR-ORDER-', bo.id)
                 OR ft.ref_flux_global LIKE CONCAT('BAR-ORDER-', bo.id, '-INVOICE-%')
               )
          )
        GROUP BY YEAR(bo.created_at), MONTH(bo.created_at)`,
      yearParams
    );
    barOrders.forEach((row) => {
      getBucket('bar', row.annee, row.mois).ca += Number(row.montant) || 0;
    });
  }

  return buckets;
}

// Ventilation mensuelle du CA et des charges, filtrable par département et/ou année.
// Retourne un tableau trié [{ department, year, month, ca, charges, solde }, ...].
async function monthlyDepartmentBreakdown({ department, year } = {}) {
  const normalisedDepartment = department ? normaliseModule(department) : undefined;
  if (department && !normalisedDepartment) {
    throw new Error(`Département inconnu: "${department}" (attendus: ${DEPARTMENTS.join(', ')})`);
  }
  const parsedYear = year !== undefined ? Number(year) : undefined;
  if (year !== undefined && !Number.isInteger(parsedYear)) {
    throw new Error('year doit être un entier (ex: 2026)');
  }

  const buckets = await buildMonthlyBuckets({ year: parsedYear });

  return [...buckets.values()]
    .filter((row) => !normalisedDepartment || row.department === normalisedDepartment)
    .map((row) => ({ ...row, solde: row.ca - row.charges }))
    .sort((a, b) => a.department.localeCompare(b.department) || a.year - b.year || a.month - b.month);
}

// Cas d'usage concret : consulter le CA/les charges d'UN département pour UN mois précis
// (ex. "Hôtel" pour novembre 2026), sans recalcul manuel côté client.
async function departmentMonthSummary({ department, year, month }) {
  const normalisedDepartment = normaliseModule(department);
  if (!normalisedDepartment) {
    throw new Error(`Département inconnu: "${department}" (attendus: ${DEPARTMENTS.join(', ')})`);
  }
  const parsedYear = Number(year);
  const parsedMonth = Number(month);
  if (!Number.isInteger(parsedYear)) throw new Error('year doit être un entier (ex: 2026)');
  if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) {
    throw new Error('month doit être un entier entre 1 et 12');
  }

  const buckets = await buildMonthlyBuckets({ year: parsedYear });
  const bucket = buckets.get(monthKey(normalisedDepartment, parsedYear, parsedMonth))
    || emptyBucket(normalisedDepartment, parsedYear, parsedMonth);

  return { ...bucket, solde: bucket.ca - bucket.charges };
}

async function periodDepartmentBreakdown({ period, department, startDate, endDate }) {
  const normalisedDepartment = department ? normaliseModule(department) : undefined;
  if (department && !normalisedDepartment) {
    throw new Error(`Département inconnu: "${department}" (attendus: ${DEPARTMENTS.join(', ')})`);
  }
  if (!['daily', 'weekly'].includes(period)) throw new Error('period doit être daily ou weekly');

  const periodStart = period === 'daily'
    ? (column) => `DATE(${column})`
    : (column) => `DATE_SUB(DATE(${column}), INTERVAL WEEKDAY(${column}) DAY)`;
  const periodEnd = period === 'daily'
    ? (column) => `DATE(${column})`
    : (column) => `DATE_ADD(${periodStart(column)}, INTERVAL 6 DAY)`;
  const formattedPeriodStart = (column) => `DATE_FORMAT(${periodStart(column)}, '%Y-%m-%d')`;
  const formattedPeriodEnd = (column) => `DATE_FORMAT(${periodEnd(column)}, '%Y-%m-%d')`;
  const dateFilter = (column) => `${column} >= ? AND ${column} < DATE_ADD(?, INTERVAL 1 DAY)`;
  const keyFor = (module, start) => `${module}|${start}`;
  const buckets = new Map();
  const getBucket = (module, start, end) => {
    const key = keyFor(module, start);
    if (!buckets.has(key)) buckets.set(key, { department: module, start_date: start, end_date: end, ca: 0, charges: 0 });
    return buckets.get(key);
  };

  const [ledger] = await pool.query(
    `SELECT UPPER(module) AS module, type_flux, ${formattedPeriodStart('created_at')} AS period_start,
            ${formattedPeriodEnd('created_at')} AS period_end, COALESCE(SUM(montant), 0) AS montant
     FROM financial_transactions
     WHERE UPPER(module) IN ('RESTAURANT', 'HEBERGEMENT', 'HOTEL', 'BAR', 'SPA')
       AND (
         UPPER(COALESCE(type_flux, '')) LIKE 'SORTIE%'
         OR (
           UPPER(COALESCE(type_flux, '')) LIKE 'ENTREE%'
           AND UPPER(COALESCE(moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'OFFERT', 'CHAMBRE', 'MULTI')
         )
       )
       AND created_at IS NOT NULL AND ${dateFilter('created_at')}
     GROUP BY UPPER(module), type_flux, ${formattedPeriodStart('created_at')}, ${formattedPeriodEnd('created_at')}`,
    [startDate, endDate]
  );
  ledger.forEach((row) => {
    const module = normaliseModule(row.module);
    if (!module) return;
    const bucket = getBucket(module, row.period_start, row.period_end);
    const flux = String(row.type_flux || '').toUpperCase();
    if (flux.startsWith('ENTREE')) bucket.ca += Number(row.montant) || 0;
    else if (flux.startsWith('SORTIE')) bucket.charges += Number(row.montant) || 0;
  });

  const [paymentColumns] = await pool.query('SHOW COLUMNS FROM payments');
  const paymentDate = paymentColumns.some((column) => column.Field === 'date_paiement')
    ? 'COALESCE(p.date_paiement, o.created_at)'
    : 'o.created_at';
  const [unlinkedRestaurantPayments] = await pool.query(
    `SELECT ${formattedPeriodStart(paymentDate)} AS period_start,
            ${formattedPeriodEnd(paymentDate)} AS period_end,
            COALESCE(SUM(p.montant), 0) AS montant
       FROM orders o
       INNER JOIN payments p ON p.order_id = o.id
      WHERE UPPER(COALESCE(o.source_module, '')) = 'RESTAURANT'
        AND UPPER(COALESCE(o.statut, '')) IN ('PAYEE', 'PAYE')
        AND UPPER(COALESCE(p.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
        AND ${paymentDate} IS NOT NULL
        AND ${dateFilter(paymentDate)}
        AND NOT EXISTS (
          SELECT 1 FROM financial_transactions ft
           WHERE UPPER(ft.module) = 'RESTAURANT'
             AND UPPER(COALESCE(ft.type_flux, '')) LIKE 'ENTREE%'
             AND ft.reference_id = o.id
        )
      GROUP BY ${formattedPeriodStart(paymentDate)}, ${formattedPeriodEnd(paymentDate)}`,
    [startDate, endDate]
  );
  unlinkedRestaurantPayments.forEach((row) => {
    getBucket('restaurant', row.period_start, row.period_end).ca += Number(row.montant) || 0;
  });

  const [unlinkedHotelReservations] = await pool.query(
    `SELECT ${formattedPeriodStart('r.date_depart')} AS period_start,
            ${formattedPeriodEnd('r.date_depart')} AS period_end,
            COALESCE(SUM(r.montant_encaisse), 0) AS montant
       FROM reservations r
      WHERE UPPER(COALESCE(r.statut, '')) = 'TERMINEE'
        AND r.date_depart IS NOT NULL
        AND ${dateFilter('r.date_depart')}
        AND NOT EXISTS (
          SELECT 1 FROM reservation_payments rp WHERE rp.reservation_id = r.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM financial_transactions ft
           WHERE ft.ref_flux_global IN (
             CONCAT('HOTEL-RESERVATION-', r.id),
             CONCAT('HEBERGEMENT-RESERVATION-', r.id)
           )
        )
      GROUP BY ${formattedPeriodStart('r.date_depart')}, ${formattedPeriodEnd('r.date_depart')}`,
    [startDate, endDate]
  );
  unlinkedHotelReservations.forEach((row) => {
    getBucket('hotel', row.period_start, row.period_end).ca += Number(row.montant) || 0;
  });

  const [[barOrdersTable]] = await pool.query("SHOW TABLES LIKE 'bar_orders'");
  if (barOrdersTable) {
    const [barOrders] = await pool.query(
      `SELECT ${formattedPeriodStart('bo.created_at')} AS period_start,
              ${formattedPeriodEnd('bo.created_at')} AS period_end,
              COALESCE(SUM(bo.montant_total), 0) AS montant
         FROM bar_orders bo
        WHERE UPPER(COALESCE(bo.statut, '')) = 'ENCAISSEE'
          AND UPPER(COALESCE(bo.moyen_paiement, '')) NOT IN ('', 'CREDIT', 'GRATUIT', 'MULTI')
          AND bo.created_at IS NOT NULL
          AND ${dateFilter('bo.created_at')}
          AND NOT EXISTS (
            SELECT 1 FROM financial_transactions ft
             WHERE UPPER(ft.module) = 'BAR'
               AND (
                 ft.ref_flux_global = CONCAT('BAR-ORDER-', bo.id)
                 OR ft.ref_flux_global LIKE CONCAT('BAR-ORDER-', bo.id, '-INVOICE-%')
               )
          )
        GROUP BY ${formattedPeriodStart('bo.created_at')}, ${formattedPeriodEnd('bo.created_at')}`,
      [startDate, endDate]
    );
    barOrders.forEach((row) => {
      getBucket('bar', row.period_start, row.period_end).ca += Number(row.montant) || 0;
    });
  }

  return [...buckets.values()]
    .filter((row) => !normalisedDepartment || row.department === normalisedDepartment)
    .map((row) => ({ ...row, solde: row.ca - row.charges }))
    .sort((a, b) => a.department.localeCompare(b.department) || a.start_date.localeCompare(b.start_date));
}

module.exports = {
  monthlyDepartmentBreakdown,
  departmentMonthSummary,
  periodDepartmentBreakdown,
};
