const { pool, withTransaction } = require('../config/db');
const ApiError = require('../utils/ApiError');

let schemaReady;

async function ensureTable() {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS restaurant_conference_bookings (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        salle ENUM('GRANDE', 'PETITE') NOT NULL,
        duree ENUM('JOURNEE', 'DEMI_JOURNEE') NOT NULL DEFAULT 'JOURNEE',
        date_reservation DATE NOT NULL,
        client VARCHAR(120) DEFAULT NULL,
        montant DECIMAL(15,2) NOT NULL,
        moyen_paiement VARCHAR(30) NOT NULL,
        created_by BIGINT UNSIGNED DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id), KEY idx_conference_date (date_reservation), KEY idx_conference_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((error) => { schemaReady = undefined; throw error; });
    schemaReady = schemaReady.then(async () => {
      const [columns] = await pool.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'restaurant_conference_bookings' AND COLUMN_NAME = 'duree'`
      );
      if (!columns.length) await pool.query("ALTER TABLE restaurant_conference_bookings ADD COLUMN duree ENUM('JOURNEE', 'DEMI_JOURNEE') NOT NULL DEFAULT 'JOURNEE' AFTER salle");
    }).catch((error) => { schemaReady = undefined; throw error; });
  }
  return schemaReady;
}

async function listBookings({ startDate, endDate } = {}) {
  await ensureTable();
  const clauses = [];
  const params = [];
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) { clauses.push('date_reservation >= ?'); params.push(startDate); }
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) { clauses.push('date_reservation <= ?'); params.push(endDate); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.query(`SELECT * FROM restaurant_conference_bookings ${where} ORDER BY created_at DESC LIMIT 1000`, params);
  return rows.map((row) => ({ ...row, id: Number(row.id), montant: Number(row.montant), date_reservation: String(row.date_reservation).slice(0, 10) }));
}

async function createBooking({ salle, duree, dateReservation, client, moyenPaiement, userId }) {
  await ensureTable();
  const room = String(salle || '').toUpperCase();
  const prices = { GRANDE: 600000, PETITE: 400000 };
  if (!prices[room]) throw ApiError.badRequest('Choisissez une salle valide.');
  const duration = String(duree || 'JOURNEE').toUpperCase();
  if (!['JOURNEE', 'DEMI_JOURNEE'].includes(duration)) throw ApiError.badRequest('Choisissez une durée valide.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateReservation || ''))) throw ApiError.badRequest('La date de réservation est invalide.');
  const payment = String(moyenPaiement || '').toUpperCase();
  const methods = ['ESPECES', 'TPE', 'MVOLA', 'ORANGE_MONEY', 'CARTE', 'VIREMENT'];
  if (!methods.includes(payment)) throw ApiError.badRequest('Mode de paiement invalide.');
  const amount = duration === 'DEMI_JOURNEE' ? prices[room] / 2 : prices[room];
  const guest = String(client || '').trim().slice(0, 120) || null;
  return withTransaction(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO restaurant_conference_bookings (salle, duree, date_reservation, client, montant, moyen_paiement, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, [room, duration, dateReservation, guest, amount, payment, userId || null]
    );
    await conn.query(
      `INSERT INTO financial_transactions (module, type_flux, montant, moyen_paiement, description, statut_sync, created_at)
       VALUES ('RESTAURANT', 'ENTREE', ?, ?, ?, 'SYNCED', NOW())`,
      [amount, payment, `Location salle de conférence ${room === 'GRANDE' ? 'grande' : 'petite'} (${duration === 'DEMI_JOURNEE' ? 'demi-journée' : 'journée'})${guest ? ` - ${guest}` : ''} (${dateReservation})`]
    );
    const [[row]] = await conn.query('SELECT * FROM restaurant_conference_bookings WHERE id = ?', [result.insertId]);
    return { ...row, id: Number(row.id), montant: Number(row.montant), date_reservation: String(row.date_reservation).slice(0, 10) };
  });
}

module.exports = { listBookings, createBooking };
