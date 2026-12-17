// models/hebergementModel.js
const { pool, withTransaction } = require('../config/db');
const { createCrudModel } = require('./crudFactory');
const stockModel = require('./stockModel');
const ApiError = require('../utils/ApiError');
const crypto = require('crypto');
const { validateHotelPayment, getHotelPaymentStatus, roundMoney, isIdempotentReplay } = require('../utils/hotelPaymentRules');

const RoomTypes = createCrudModel({
  table: 'room_types', pk: 'id', fields: ['nom', 'description', 'prix_base'], sortable: ['id', 'nom', 'prix_base'],
});

const Rooms = createCrudModel({
  table: 'rooms', pk: 'id',
  fields: ['room_type_id', 'numero', 'capacite', 'prix_nuit', 'statut', 'etage'],
  sortable: ['id', 'numero', 'statut', 'prix_nuit', 'etage'],
});

Rooms.findAll = async function ({ whereSql = '', whereValues = [], orderBy = '`id` DESC', limit, offset } = {}) {
  let query = `SELECT rooms.*, EXISTS(SELECT 1 FROM reservations WHERE reservations.room_id = rooms.id AND COALESCE(reservations.statut, '') NOT IN ('TERMINEE', 'ANNULEE', 'NO_SHOW') LIMIT 1) AS has_reservations FROM rooms`;
  if (whereSql) query += ` ${whereSql}`;
  query += ` ORDER BY ${orderBy}`;
  const params = [...whereValues];
  if (limit !== undefined) {
    query += ' LIMIT ? OFFSET ?';
    params.push(limit, offset || 0);
  }
  const [rows] = await pool.query(query, params);
  return rows;
};

async function updateRoom(id, data) {
  return withTransaction(async (conn) => {
    const [existingRows] = await conn.query('SELECT * FROM rooms WHERE id = ? FOR UPDATE', [id]);
    const existing = existingRows[0];
    if (!existing) throw new Error(`Chambre #${id} introuvable`);

    const statusChanged = data.statut !== undefined && data.statut !== existing.statut;
    if (statusChanged) {
      const [reservations] = await conn.query(
        "SELECT id FROM reservations WHERE room_id = ? AND COALESCE(statut, '') NOT IN ('TERMINEE', 'ANNULEE', 'NO_SHOW') LIMIT 1",
        [id]
      );
      if (reservations.length) {
        const error = new Error('Le statut ne peut pas être modifié car cette chambre est liée à une réservation.');
        error.statusCode = 409;
        throw error;
      }
    }

    const fields = Rooms.fields.filter((field) => data[field] !== undefined);
    if (fields.length) {
      const values = fields.map((field) => data[field] && typeof data[field] === 'object' ? JSON.stringify(data[field]) : data[field]);
      await conn.query(
        `UPDATE rooms SET ${fields.map((field) => `\`${field}\` = ?`).join(', ')} WHERE id = ?`,
        [...values, id]
      );
    }

    if (statusChanged) {
      await conn.query(
        `INSERT INTO room_status_history (room_id, ancien_statut, nouveau_statut, changed_at)
         VALUES (?, ?, ?, NOW())`,
        [id, existing.statut, data.statut]
      );
    }

    const [updatedRows] = await conn.query('SELECT * FROM rooms WHERE id = ?', [id]);
    return updatedRows[0];
  });
}

Rooms.update = updateRoom;

const Equipments = createCrudModel({
  table: 'equipments', pk: 'id',
  fields: ['code', 'nom', 'categorie', 'description', 'zone', 'quantite', 'is_consumable'],
  sortable: ['id', 'nom', 'categorie', 'zone'],
});

const RoomEquipments = createCrudModel({
  table: 'room_equipments', pk: 'id',
  fields: ['room_id', 'equipment_id', 'quantite', 'statut', 'zone'],
  sortable: ['id', 'statut', 'zone'],
});

const RoomMaintenance = createCrudModel({
  table: 'room_maintenance', pk: 'id',
  fields: ['room_id', 'equipment_id', 'type_intervention', 'description', 'statut',
    'date_declaration', 'date_resolution', 'cout', 'created_by', 'location',
    'equipment_label', 'worker_id', 'execution_date', 'finish_date',
    'materials_cost', 'labor_cost', 'total_cost', 'materials_used'],
  sortable: ['id', 'statut', 'date_declaration'],
});

const MaintenanceWorkers = createCrudModel({
  table: 'maintenance_workers', pk: 'id',
  fields: ['nom', 'prenom', 'telephone', 'email', 'specialite', 'date_debut', 'date_fin', 'statut', 'photo_url', 'id_photo_url', 'contract_url', 'quote_url', 'time_slot'],
  sortable: ['id', 'nom', 'specialite', 'date_debut'],
});

const RoomMinibar = createCrudModel({
  table: 'room_minibar', pk: 'id',
  fields: ['room_id', 'product_id', 'quantite', 'seuil_alerte'],
  sortable: ['id', 'quantite'],
});

const RoomStatusHistory = createCrudModel({
  table: 'room_status_history', pk: 'id',
  fields: ['room_id', 'ancien_statut', 'nouveau_statut', 'commentaire', 'changed_by', 'changed_at'],
  sortable: ['id', 'changed_at'],
});

const Reservations = createCrudModel({
  table: 'reservations', pk: 'id',
  fields: ['client_id', 'room_id', 'pax', 'date_arrivee', 'date_depart', 'reservation_group_id', 'pdj_inclus', 'formule_repas', 'pdj_article_nom', 'pdj_tarif', 'decoration_type', 'lit_bebe', 'lit_supplementaire', 'is_danger', 'observation', 'moyen_paiement', 'montant_brut', 'remise_pourcentage', 'montant_remise', 'remise_validee_par', 'remise_validee_at', 'montant_total', 'statut', 'type_reservation', 'tarif_category', 'laundry_included', 'laundry_price', 'manual_price', 'services_extras', 'services_extras_total', 'created_by', 'modified_by', 'created_at', 'updated_at'],
  sortable: ['id', 'date_arrivee', 'date_depart', 'statut', 'created_at', 'updated_at'],
});

const reservationsFindAll = Reservations.findAll;
const reservationsFindById = Reservations.findById;
const reservationsCreate = Reservations.create;
const reservationsCrudUpdate = Reservations.update;
const reservationsRemove = Reservations.remove;
let reservationModificationTableExists;

async function hasReservationModificationTable() {
  if (reservationModificationTableExists === undefined) {
    const [rows] = await pool.query(
      "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hotel_reservation_modifications' LIMIT 1"
    );
    reservationModificationTableExists = rows.length > 0;
  }
  return reservationModificationTableExists;
}

async function findReservationWithDetails(id, includeClientContact = false) {
  const clientContactColumns = includeClientContact
    ? 'c.telephone AS client_telephone, c.email AS client_email, c.adresse AS client_adresse,'
    : '';
  // Check if tracking columns exist
  const [trackingColumns] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME IN ('created_by', 'modified_by')"
  );
  const hasTracking = trackingColumns.length >= 2;

  let query, params;
  if (hasTracking) {
    query = `SELECT r.*, c.nom AS client_nom, c.prenom AS client_prenom, c.type_client AS client_type_client,
            ${clientContactColumns} room.numero AS room_numero,
            COALESCE(company.nom_societe, tour_operator.nom_societe) AS client_nom_societe,
            COALESCE(company.nif, tour_operator.nif) AS client_nif,
            COALESCE(company.stat, tour_operator.stat) AS client_stat,
            COALESCE(company.rcs, tour_operator.rcs) AS client_rcs,
            creator.nom AS created_by_nom, creator.prenom AS created_by_prenom,
            modifier.nom AS modified_by_nom, modifier.prenom AS modified_by_prenom,
            (COALESCE(r.montant_paye, 0) >= COALESCE(r.montant_total, 0)) AS est_payee,
            CASE
              WHEN GREATEST(COALESCE(r.montant_total, 0) - COALESCE(r.montant_paye, 0), 0) <= 0
                THEN CASE WHEN COALESCE(r.montant_gratuit, 0) > 0 THEN 'GRATUIT' ELSE 'PAYE' END
              WHEN COALESCE(r.montant_credit, 0) > 0 THEN 'CREDIT'
              WHEN COALESCE(r.montant_gratuit, 0) > 0 THEN 'GRATUIT'
              WHEN COALESCE(r.montant_paye, 0) > 0 THEN 'PARTIELLEMENT_PAYE'
              ELSE 'IMPAYE'
            END AS statut_paiement,
            GREATEST(COALESCE(r.montant_total, 0) - COALESCE(r.montant_paye, 0), 0) AS montant_restant
     FROM reservations r
     LEFT JOIN clients c ON c.id = r.client_id
     LEFT JOIN rooms room ON room.id = r.room_id
     LEFT JOIN hotel_societes company ON company.client_id = c.id
     LEFT JOIN hotel_tour_operators tour_operator ON tour_operator.client_id = c.id
     LEFT JOIN users creator ON creator.id_admin = r.created_by
     LEFT JOIN users modifier ON modifier.id_admin = r.modified_by
     WHERE r.id = ? LIMIT 1`;
    params = [id];
  } else {
    query = `SELECT r.*, c.nom AS client_nom, c.prenom AS client_prenom, c.type_client AS client_type_client,
            ${clientContactColumns} room.numero AS room_numero,
            COALESCE(company.nom_societe, tour_operator.nom_societe) AS client_nom_societe,
            COALESCE(company.nif, tour_operator.nif) AS client_nif,
            COALESCE(company.stat, tour_operator.stat) AS client_stat,
            COALESCE(company.rcs, tour_operator.rcs) AS client_rcs,
            (COALESCE(r.montant_paye, 0) >= COALESCE(r.montant_total, 0)) AS est_payee,
            CASE
              WHEN GREATEST(COALESCE(r.montant_total, 0) - COALESCE(r.montant_paye, 0), 0) <= 0
                THEN CASE WHEN COALESCE(r.montant_gratuit, 0) > 0 THEN 'GRATUIT' ELSE 'PAYE' END
              WHEN COALESCE(r.montant_credit, 0) > 0 THEN 'CREDIT'
              WHEN COALESCE(r.montant_gratuit, 0) > 0 THEN 'GRATUIT'
              WHEN COALESCE(r.montant_paye, 0) > 0 THEN 'PARTIELLEMENT_PAYE'
              ELSE 'IMPAYE'
            END AS statut_paiement,
            GREATEST(COALESCE(r.montant_total, 0) - COALESCE(r.montant_paye, 0), 0) AS montant_restant
     FROM reservations r
     LEFT JOIN clients c ON c.id = r.client_id
     LEFT JOIN rooms room ON room.id = r.room_id
     LEFT JOIN hotel_societes company ON company.client_id = c.id
     LEFT JOIN hotel_tour_operators tour_operator ON tour_operator.client_id = c.id
     WHERE r.id = ? LIMIT 1`;
    params = [id];
  }

  const [rows] = await pool.query(query, params);
  const reservation = rows[0] || null;
  if (!reservation) return null;

  const [occupants] = await pool.query(
    `SELECT id, room_id, nom, prenom, telephone, email
     FROM hotel_occupants WHERE reservation_id = ? ORDER BY id`,
    [id]
  );
  reservation.occupants = occupants;
  if (await hasReservationModificationTable()) {
    const [modifications] = await pool.query(
      `SELECT previous_data, new_data, changed_at
       FROM hotel_reservation_modifications WHERE reservation_id = ?
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [id]
    );
    if (modifications[0]) {
      const parseSnapshot = (value) => typeof value === 'string' ? JSON.parse(value) : value;
      reservation.latest_modification = {
        previous_data: parseSnapshot(modifications[0].previous_data),
        new_data: parseSnapshot(modifications[0].new_data),
        changed_at: modifications[0].changed_at,
      };
    }
  }
  return reservation;
}

Reservations.findAll = async function (options) {
  const rows = await reservationsFindAll.call(this, options);
  return Promise.all(rows.map((row) => findReservationWithDetails(row.id)));
};

// New function to get reservations with user info for history filtering
async function findReservationsWithUserDetails(options = {}) {
  // Check if tracking columns exist
  const [trackingColumns] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME IN ('created_by', 'modified_by', 'created_at')"
  );
  const hasTracking = trackingColumns.length >= 3;

  let query, params;
  
  if (hasTracking) {
    query = `
      SELECT r.*, c.nom AS client_nom, c.prenom AS client_prenom, room.numero AS room_numero,
             creator.nom AS created_by_nom, creator.prenom AS created_by_prenom,
             modifier.nom AS modified_by_nom, modifier.prenom AS modified_by_prenom
      FROM reservations r
      LEFT JOIN clients c ON c.id = r.client_id
      LEFT JOIN rooms room ON room.id = r.room_id
      LEFT JOIN users creator ON creator.id_admin = r.created_by
      LEFT JOIN users modifier ON modifier.id_admin = r.modified_by
    `;
  } else {
    query = `
      SELECT r.*, c.nom AS client_nom, c.prenom AS client_prenom, room.numero AS room_numero
      FROM reservations r
      LEFT JOIN clients c ON c.id = r.client_id
      LEFT JOIN rooms room ON room.id = r.room_id
    `;
  }
  
  const conditions = [];
  params = [];
  
  if (hasTracking && options.userId) {
    conditions.push('(r.created_by = ? OR r.modified_by = ?)');
    params.push(options.userId, options.userId);
  }
  
  if (hasTracking && options.startDate) {
    conditions.push('r.created_at >= ?');
    params.push(options.startDate);
  }
  
  if (hasTracking && options.endDate) {
    conditions.push('r.created_at <= ?');
    params.push(options.endDate);
  }
  
  if (options.statut) {
    conditions.push('r.statut = ?');
    params.push(options.statut);
  }
  
  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }
  
  if (hasTracking) {
    query += ' ORDER BY r.created_at DESC';
  } else {
    query += ' ORDER BY r.id DESC';
  }
  
  if (options.limit) {
    query += ' LIMIT ?';
    params.push(options.limit);
  }
  
  if (options.offset) {
    query += ' OFFSET ?';
    params.push(options.offset);
  }
  
  const [rows] = await pool.query(query, params);
  return rows;
}

Reservations.findById = function (id) {
  return findReservationWithDetails(id, true);
};
Reservations.create = async function (data) {
  const row = await reservationsCreate.call(this, data);
  return findReservationWithDetails(row.id);
};
Reservations.update = async function (id, data, modifiedBy = null) {
  const [currentRows] = await pool.query(
    `SELECT r.room_id, room.numero AS room_number, r.pax, r.date_arrivee, r.date_depart, r.formule_repas, r.pdj_inclus,
            rt.nom AS room_type_name
     FROM reservations r LEFT JOIN rooms room ON room.id = r.room_id
     LEFT JOIN room_types rt ON rt.id = room.room_type_id WHERE r.id = ? LIMIT 1`,
    [id]
  );
  const reservationBefore = currentRows[0];
  if (!reservationBefore) throw ApiError.notFound('Réservation introuvable');
  const snapshotValues = (record) => ({
    room_id: Number(record.room_id),
    room_number: record.room_number || '',
    pax: Number(record.pax || 0),
    room_type: record.room_type_name || 'Standard',
    date_arrivee: String(record.date_arrivee).slice(0, 10),
    date_depart: String(record.date_depart).slice(0, 10),
    formule_repas: record.formule_repas || (record.pdj_inclus ? 'PETIT_DEJEUNER' : 'SANS_PENSION'),
  });
  const previousSnapshot = snapshotValues(reservationBefore);
  const movesRoom = Object.prototype.hasOwnProperty.call(data || {}, 'room_id');
  const changesDates = Object.prototype.hasOwnProperty.call(data || {}, 'date_arrivee')
    || Object.prototype.hasOwnProperty.call(data || {}, 'date_depart');
  const changesSchedule = movesRoom || changesDates;
  const changesToCancelled = String(data?.statut || '').toUpperCase() === 'ANNULEE';
  let previousReservation = null;
  let scheduleHistory = null;
  if (changesSchedule || changesToCancelled) {
    const [[current]] = await pool.query('SELECT room_id, date_arrivee, date_depart, statut FROM reservations WHERE id = ? LIMIT 1', [id]);
    if (!current) throw ApiError.notFound('Réservation introuvable');
    previousReservation = current;
    const roomId = movesRoom ? Number(data.room_id) : Number(current.room_id);
    const dateArrivee = data.date_arrivee || current.date_arrivee;
    const dateDepart = data.date_depart || current.date_depart;
    const scheduleChanged = roomId !== Number(current.room_id)
      || String(dateArrivee).slice(0, 10) !== String(current.date_arrivee).slice(0, 10)
      || String(dateDepart).slice(0, 10) !== String(current.date_depart).slice(0, 10);
    if (scheduleChanged) {
      const reason = String(data.reason || '').trim();
      if (!reason) throw ApiError.badRequest('Le motif du déplacement ou du changement de dates est obligatoire.');
      scheduleHistory = {
        action: 'RESERVATION_MOVE', reservationId: id, roomId, oldRoomId: Number(current.room_id),
        oldDateArrivee: String(current.date_arrivee).slice(0, 10),
        oldDateDepart: String(current.date_depart).slice(0, 10),
        newDateArrivee: String(dateArrivee).slice(0, 10), newDateDepart: String(dateDepart).slice(0, 10),
        reason, changedBy: modifiedBy,
      };
    }
    if (new Date(dateDepart) <= new Date(dateArrivee)) throw ApiError.badRequest('La date de départ doit être après la date d’arrivée');
    const targetRoom = roomId ? await Rooms.findById(roomId) : null;
    if (!targetRoom) throw ApiError.badRequest('Chambre introuvable');
    if (roomId !== Number(current.room_id) && ['MAINTENANCE', 'HORS_SERVICE'].includes(String(targetRoom.statut || '').toUpperCase())) {
      throw ApiError.conflict('Cette chambre est indisponible pour cause de maintenance ou hors service');
    }
    if ((roomId !== Number(current.room_id) || changesDates) && !(await isRoomAvailable(roomId, dateArrivee, dateDepart, id))) {
      throw ApiError.conflict('Chambre non disponible sur cette période');
    }
  }
  const changesAmount = Object.prototype.hasOwnProperty.call(data || {}, 'montant_total');
  const willComplete = String(data?.statut || '').toUpperCase() === 'TERMINEE';
  if (willComplete || changesAmount) {
    const [[current]] = await pool.query('SELECT statut, montant_total FROM reservations WHERE id = ? LIMIT 1', [id]);
    const nextStatut = data?.statut !== undefined ? String(data.statut).toUpperCase() : String(current?.statut || '').toUpperCase();
    const nextMontant = changesAmount ? Number(data.montant_total) : Number(current?.montant_total);
    if (nextStatut === 'TERMINEE' && !(nextMontant > 0)) throw new Error('Montant de réservation invalide');
  }
  
  // Check if modified_by column exists before using it
  const [columns] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME = 'modified_by'"
  );
  const hasModifiedBy = columns.length > 0;
  
  // Add modified_by to the data only if column exists
  const updateData = { ...data };
  delete updateData.reason;
  if (modifiedBy && hasModifiedBy) {
    updateData.modified_by = modifiedBy;
  }
  
  await reservationsCrudUpdate.call(this, id, updateData);
  if (await hasReservationModificationTable()) {
    const [afterRows] = await pool.query(
      `SELECT r.room_id, room.numero AS room_number, r.pax, r.date_arrivee, r.date_depart, r.formule_repas, r.pdj_inclus,
              rt.nom AS room_type_name
       FROM reservations r LEFT JOIN rooms room ON room.id = r.room_id
       LEFT JOIN room_types rt ON rt.id = room.room_type_id WHERE r.id = ? LIMIT 1`,
      [id]
    );
    const nextSnapshot = snapshotValues(afterRows[0]);
    if (JSON.stringify(previousSnapshot) !== JSON.stringify(nextSnapshot)) {
      await pool.query(
        `INSERT INTO hotel_reservation_modifications
          (reservation_id, previous_data, new_data, changed_by)
         VALUES (?, ?, ?, ?)`,
        [id, JSON.stringify(previousSnapshot), JSON.stringify(nextSnapshot), modifiedBy]
      );
    }
  }
  if (changesToCancelled && previousReservation) {
    await pool.query('UPDATE rooms SET statut = "LIBRE" WHERE id = ? AND statut = "RESERVEE"', [previousReservation.room_id]);
  }
  if (movesRoom && previousReservation && Number(data.room_id) !== Number(previousReservation.room_id)) {
    const status = String(data.statut || previousReservation.statut || '').toUpperCase();
    await pool.query('UPDATE hotel_occupants SET room_id = ? WHERE reservation_id = ?', [data.room_id, id]);
    if (['EN_COURS', 'CHECKED_IN'].includes(status)) {
      await pool.query('UPDATE rooms SET statut = "LIBRE" WHERE id = ? AND statut = "OCCUPEE"', [previousReservation.room_id]);
      await pool.query('UPDATE rooms SET statut = "OCCUPEE" WHERE id = ?', [data.room_id]);
    } else {
      await pool.query('UPDATE rooms SET statut = "LIBRE" WHERE id = ? AND statut = "RESERVEE"', [previousReservation.room_id]);
      await pool.query('UPDATE rooms SET statut = "RESERVEE" WHERE id = ? AND statut = "LIBRE"', [data.room_id]);
    }
  }
  if (scheduleHistory) await recordHotelPlanningHistory(scheduleHistory);
  if (changesAmount) await ensureEditableProformaInvoice(id, { syncTotal: true });
  return findReservationWithDetails(id);
};
Reservations.remove = async function (id) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT room_id FROM reservations WHERE id = ? LIMIT 1', [id]);
    if (!rows[0]) return false;

    await conn.query('DELETE FROM stays WHERE reservation_id = ?', [id]);
    await conn.query(
      `DELETE FROM financial_transactions
       WHERE ref_flux_global IN (?, ?) OR ref_flux_global LIKE ? OR ref_flux_global LIKE ?`,
      [`HEBERGEMENT-RESERVATION-${id}`, `HOTEL-RESERVATION-${id}`, `HEBERGEMENT-RESERVATION-${id}-R%`, `HOTEL-RESERVATION-${id}-R%`]
    );
    await conn.query('DELETE FROM reservation_payments WHERE reservation_id = ?', [id]).catch(() => {});
    const [result] = await conn.query('DELETE FROM reservations WHERE id = ?', [id]);
    await conn.query(
      'UPDATE rooms SET statut = "LIBRE" WHERE id = ? AND statut = "RESERVEE"',
      [rows[0].room_id]
    );

    return result.affectedRows > 0;
  });
};

Rooms.remove = async function (id) {
  return withTransaction(async (conn) => {
    const [rooms] = await conn.query('SELECT id FROM rooms WHERE id = ? LIMIT 1', [id]);
    if (!rooms[0]) return false;

    await conn.query(
      'DELETE FROM reservation_guests WHERE reservation_id IN (SELECT id FROM reservations WHERE room_id = ?)',
      [id]
    );
    await conn.query(
      'DELETE FROM stays WHERE reservation_id IN (SELECT id FROM reservations WHERE room_id = ?)',
      [id]
    );
    await conn.query('DELETE FROM reservations WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM room_equipments WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM room_minibar WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM housekeeping_tasks WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM lost_and_found WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM minibar_consumptions WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM room_maintenance WHERE room_id = ?', [id]);
    await conn.query('DELETE FROM room_status_history WHERE room_id = ?', [id]);

    const [result] = await conn.query('DELETE FROM rooms WHERE id = ?', [id]);
    return result.affectedRows > 0;
  });
};

const ReservationGuests = createCrudModel({
  table: 'reservation_guests', pk: 'id',
  fields: ['reservation_id', 'nom', 'prenom', 'date_naissance', 'type_piece', 'numero_piece'],
  sortable: ['id', 'nom'],
});

const Stays = createCrudModel({
  table: 'stays', pk: 'id',
  fields: ['reservation_id', 'checkin_at', 'checkout_at'],
  sortable: ['id', 'checkin_at', 'checkout_at'],
});

const HousekeepingTasks = createCrudModel({
  table: 'housekeeping_tasks', pk: 'id',
  fields: ['room_id', 'assigned_user_id', 'type_tache', 'statut', 'commentaire', 'planned_at', 'completed_at', 'products_used'],
  sortable: ['id', 'statut', 'planned_at'],
});

const LostAndFound = createCrudModel({
  table: 'lost_and_found', pk: 'id',
  fields: ['room_id', 'client_id', 'objet', 'description', 'date_trouvee', 'statut', 'date_restitution'],
  sortable: ['id', 'date_trouvee', 'statut'],
});

const MinibarConsumptions = createCrudModel({
  table: 'minibar_consumptions', pk: 'id',
  fields: ['room_id', 'client_id', 'product_id', 'quantite', 'prix_unitaire', 'montant', 'facturee'],
  sortable: ['id', 'consumed_at', 'facturee'],
});

// Custom create method for minibar consumptions to auto-set consumed_at
MinibarConsumptions.create = async function (data) {
  const cols = this.fields.filter((f) => data[f] !== undefined);
  if (!cols.length) throw new Error(`Aucun champ valide fourni pour ${this.table}`);

  // Auto-calculate montant if not provided
  if (!data.montant && data.quantite && data.prix_unitaire) {
    data.montant = data.quantite * data.prix_unitaire;
  }

  // Convert boolean facturee to integer for database
  if (data.facturee !== undefined && typeof data.facturee === 'boolean') {
    data.facturee = data.facturee ? 1 : 0;
  }

  const placeholders = cols.map(() => '?').join(', ') + ', NOW()';
  const values = cols.map((c) => data[c]);
  const sqlCols = cols.map((c) => `\`${c}\``).join(', ') + ', `consumed_at`';

  const [result] = await pool.query(
    `INSERT INTO \`${this.table}\` (${sqlCols}) VALUES (${placeholders})`,
    values
  );
  return this.findById(result.insertId);
};

// Custom update method to handle boolean to integer conversion
const originalUpdate = MinibarConsumptions.update;
MinibarConsumptions.update = async function (id, data) {
  // Convert boolean facturee to integer for database
  if (data.facturee !== undefined && typeof data.facturee === 'boolean') {
    data.facturee = data.facturee ? 1 : 0;
  }
  return originalUpdate.call(this, id, data);
};

// Custom findById for Reservations to convert integer fields back to boolean
const originalReservationsFindById = Reservations.findById;
Reservations.findById = async function (id) {
  const row = await originalReservationsFindById.call(this, id);
  if (row) {
    if (row.pdj_inclus !== undefined) {
      row.pdj_inclus = row.pdj_inclus === 1 || row.pdj_inclus === true;
    }
    if (row.lit_bebe !== undefined) {
      row.lit_bebe = row.lit_bebe === 1 || row.lit_bebe === true;
    }
    if (row.laundry_included !== undefined) {
      row.laundry_included = row.laundry_included === 1 || row.laundry_included === true;
    }
  }
  return row;
};

// Custom findAll for Reservations to convert integer fields back to boolean
const originalReservationsFindAll = Reservations.findAll;
Reservations.findAll = async function (options) {
  const rows = await originalReservationsFindAll.call(this, options);
  return rows.map(row => {
    if (row) {
      if (row.pdj_inclus !== undefined) {
        row.pdj_inclus = row.pdj_inclus === 1 || row.pdj_inclus === true;
      }
      if (row.lit_bebe !== undefined) {
        row.lit_bebe = row.lit_bebe === 1 || row.lit_bebe === true;
      }
      if (row.laundry_included !== undefined) {
        row.laundry_included = row.laundry_included === 1 || row.laundry_included === true;
      }
    }
    return row;
  });
};

// Custom update method for Equipments to handle boolean to integer conversion
const originalEquipmentsUpdate = Equipments.update;
Equipments.update = async function (id, data) {
  // Convert boolean is_consumable to integer for database
  if (data.is_consumable !== undefined && typeof data.is_consumable === 'boolean') {
    data.is_consumable = data.is_consumable ? 1 : 0;
  }
  return originalEquipmentsUpdate.call(this, id, data);
};

// Custom findById for Equipments to convert integer is_consumable back to boolean
const originalEquipmentsFindById = Equipments.findById;
Equipments.findById = async function (id) {
  const row = await originalEquipmentsFindById.call(this, id);
  if (row && row.is_consumable !== undefined) {
    row.is_consumable = row.is_consumable === 1 || row.is_consumable === true;
  }
  return row;
};

// Custom findAll for Equipments to convert integer is_consumable back to boolean
const originalEquipmentsFindAll = Equipments.findAll;
Equipments.findAll = async function (options) {
  const rows = await originalEquipmentsFindAll.call(this, options);
  return rows.map(row => {
    if (row && row.is_consumable !== undefined) {
      row.is_consumable = row.is_consumable === 1 || row.is_consumable === true;
    }
    return row;
  });
};

// Custom findById to convert integer facturee back to boolean
const originalFindById = MinibarConsumptions.findById;
MinibarConsumptions.findById = async function (id) {
  const row = await originalFindById.call(this, id);
  if (row && row.facturee !== undefined) {
    row.facturee = row.facturee === 1 || row.facturee === true;
  }
  return row;
};

// Custom findAll to convert integer facturee back to boolean
const originalFindAll = MinibarConsumptions.findAll;
MinibarConsumptions.findAll = async function (options) {
  const rows = await originalFindAll.call(this, options);
  return rows.map(row => {
    if (row && row.facturee !== undefined) {
      row.facturee = row.facturee === 1 || row.facturee === true;
    }
    return row;
  });
};

// --- Logique métier -------------------------------------------------------

// Vérifie la disponibilité d'une chambre sur une période donnée
async function isRoomAvailable(roomId, dateArrivee, dateDepart, excludeReservationId = null) {
  // Check if dates are valid
  if (!dateArrivee || !dateDepart) {
    console.log('Invalid dates:', { dateArrivee, dateDepart });
    return true; // Allow if dates are invalid (form validation should catch this)
  }
  
  let sql = `
    SELECT COUNT(*) AS conflits FROM reservations
    WHERE room_id = ? AND COALESCE(statut, '') NOT IN ('ANNULEE', 'NO_SHOW', 'TERMINEE')
    AND date_arrivee < ? AND date_depart > ?`;
  const params = [roomId, dateDepart, dateArrivee];
  if (excludeReservationId) {
    sql += ' AND id != ?';
    params.push(excludeReservationId);
  }
  console.log('Availability check:', { sql, params });
  const [rows] = await pool.query(sql, params);
  console.log('Availability result:', { roomId, dateArrivee, dateDepart, conflits: rows[0].conflits, available: rows[0].conflits === 0 });
  return rows[0].conflits === 0;
}

// Crée une réservation + ses accompagnants dans une transaction
async function createReservationWithGuests({ clientId, roomId, reservationGroupId = null, dateArrivee, dateDepart, pdjInclus = false, formuleRepas = 'SANS_PENSION', pdjArticleNom = null, pdjTarif = 0, decorationType = null, litBebe = false, litSupplementaire = false, isDanger = false, observation = null, montantTotal, montantBrut, remisePourcentage, montantRemise, statut, guests = [], occupants = [], typeReservation = 'BOOKING', origineReservation = 'DESK', tarifCategory = 'PUBLIC', laundryIncluded = false, laundryPrice = 0, manualPrice = 0, createdBy = null, servicesExtras = null, servicesExtrasTotal = 0 }) {
  return withTransaction(async (conn) => {
    // Utilise le statut envoyé par le contrôleur ou 'EN_COURS' par défaut
    const statusValue = statut || 'EN_COURS';

    // Check if created_by column exists before using it
    const [columns] = await conn.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME = 'created_by'"
    );
    const hasCreatedBy = columns.length > 0;

    let query, params;
    if (hasCreatedBy) {
      query = `INSERT INTO reservations (client_id, room_id, reservation_group_id, date_arrivee, date_depart, pdj_inclus, formule_repas, pdj_article_nom, pdj_tarif, decoration_type, lit_bebe, lit_supplementaire, is_danger, observation, montant_brut, remise_pourcentage, montant_remise, montant_total, statut, type_reservation, origine_reservation, tarif_category, laundry_included, laundry_price, manual_price, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`;
      params = [clientId, roomId, reservationGroupId, dateArrivee, dateDepart, Boolean(pdjInclus), formuleRepas, pdjArticleNom, pdjTarif, decorationType, Boolean(litBebe), Boolean(litSupplementaire), Boolean(isDanger), observation, montantBrut, remisePourcentage || 0, montantRemise || 0, montantTotal, statusValue, typeReservation, origineReservation, tarifCategory, Boolean(laundryIncluded), laundryPrice, manualPrice, createdBy];
    } else {
      query = `INSERT INTO reservations (client_id, room_id, reservation_group_id, date_arrivee, date_depart, pdj_inclus, formule_repas, pdj_article_nom, pdj_tarif, decoration_type, lit_bebe, lit_supplementaire, is_danger, observation, montant_brut, remise_pourcentage, montant_remise, montant_total, statut, type_reservation, laundry_included, laundry_price, manual_price)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      params = [clientId, roomId, reservationGroupId, dateArrivee, dateDepart, Boolean(pdjInclus), formuleRepas, pdjArticleNom, pdjTarif, decorationType, Boolean(litBebe), Boolean(litSupplementaire), Boolean(isDanger), observation, montantBrut, remisePourcentage || 0, montantRemise || 0, montantTotal, statusValue, typeReservation, Boolean(laundryIncluded), laundryPrice, manualPrice];
    }

    const [result] = await conn.query(query, params);
    const reservationId = result.insertId;
    await conn.query(
      `INSERT INTO hotel_invoices
         (reservation_id, invoice_type, numero, montant_total, statut, editable)
       VALUES (?, 'PROFORMA', ?, ?, 'EMISE', 1)`,
      [reservationId, `PF-${String(reservationId).padStart(6, '0')}`, montantTotal]
    );
    const [[proforma]] = await conn.query(
      `SELECT id FROM hotel_invoices WHERE reservation_id = ? AND invoice_type = 'PROFORMA'`,
      [reservationId]
    );
    await conn.query(
      `INSERT INTO hotel_invoice_items (invoice_id, description, quantite, prix_unitaire, montant)
       VALUES (?, 'Hébergement', 1, ?, ?)`,
      [proforma.id, montantTotal, montantTotal]
    );
    if (servicesExtras) {
      await conn.query(
        'UPDATE reservations SET services_extras = ?, services_extras_total = ? WHERE id = ?',
        [servicesExtras, servicesExtrasTotal || 0, reservationId]
      );
    }
    for (const g of guests) {
      await conn.query(
        `INSERT INTO reservation_guests (reservation_id, nom, prenom, date_naissance, type_piece, numero_piece)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [reservationId, g.nom, g.prenom || null, g.date_naissance || null, g.type_piece || null, g.numero_piece || null]
      );
    }
    for (const occupant of occupants) {
      await conn.query(
        `INSERT INTO hotel_occupants
           (reservation_id, room_id, client_id, nom, prenom, telephone, email, date_naissance, type_piece, numero_piece)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [reservationId, occupant.room_id || roomId, occupant.client_id || null, occupant.nom,
          occupant.prenom || null, occupant.telephone || null, occupant.email || null,
          occupant.date_naissance || null, occupant.type_piece || null, occupant.numero_piece || null]
      );
    }
    const [row] = await conn.query('SELECT * FROM reservations WHERE id = ?', [reservationId]);
    return row[0];
  });
}

async function validateReservationDiscount(id, validatedBy) {
  await pool.query(
    `UPDATE reservations
        SET remise_validee_par = ?, remise_validee_at = CURRENT_TIMESTAMP
      WHERE id = ? AND remise_pourcentage > 0`,
    [validatedBy, id]
  );
  return findReservationWithDetails(id);
}

async function applyReservationPaymentTransaction(conn, reservationId, {
  amount, methods, bankAccount = null, idempotencyKey, createdBy = null, canAuthorizeFree = false,
} = {}) {
  const key = String(idempotencyKey || '').trim();
  if (!key || key.length > 80) throw new Error('Une clé d’idempotence valide est requise.');
  const requestPayload = { amount: roundMoney(amount), methods };
  if (bankAccount != null) requestPayload.bankAccount = bankAccount;
  const requestHash = crypto.createHash('sha256')
    .update(JSON.stringify(requestPayload))
    .digest('hex');

    const [[reservation]] = await conn.query(
      `SELECT id, client_id, montant_total, montant_paye, montant_encaisse, montant_credit,
              montant_gratuit, statut, laundry_included, laundry_price, services_extras,
              services_extras_total
         FROM reservations WHERE id = ? FOR UPDATE`,
      [reservationId]
    );
    if (!reservation) throw new Error(`Réservation #${reservationId} introuvable.`);
    if (String(reservation.statut || '').toUpperCase() === 'ANNULEE') {
      throw new Error('Cette réservation ne peut plus être encaissée.');
    }

    const [[previous]] = await conn.query(
      'SELECT id, montant, details FROM reservation_payments WHERE reservation_id = ? AND idempotency_key = ? LIMIT 1',
      [reservation.id, key]
    );
    if (previous) {
      isIdempotentReplay(previous.details, requestHash);
      return {
        reservation_id: reservation.id,
        payment_id: previous.id,
        montant: Number(previous.montant),
        duplicate: true,
      };
    }

    const due = roundMoney(Number(reservation.montant_total || 0) - Number(reservation.montant_paye || 0));
    if (!(Number(reservation.montant_total) > 0)) throw new Error('Montant de réservation invalide.');
    const payment = validateHotelPayment({
      amount,
      balanceDue: due,
      currentCredit: Number(reservation.montant_credit || 0),
      methods,
      canAuthorizeFree,
      bankAccount,
    });

    let extras = [];
    try {
      extras = typeof reservation.services_extras === 'string'
        ? JSON.parse(reservation.services_extras || '[]')
        : reservation.services_extras || [];
    } catch { extras = []; }
    if (!Array.isArray(extras)) extras = [];

    const [[{ count }]] = await conn.query(
      'SELECT COUNT(*) AS count FROM reservation_payments WHERE reservation_id = ?',
      [reservation.id]
    );
    const sequence = Number(count) + 1;
    const baseRef = `HOTEL-RESERVATION-${reservation.id}-R${sequence}`;
    const paymentStatus = getHotelPaymentStatus({
      total: reservation.montant_total,
      covered: Number(reservation.montant_paye || 0) + payment.amountCollected + payment.amountFree,
      credit: payment.creditBalance,
      free: Number(reservation.montant_gratuit || 0) + payment.amountFree,
    });
    const methodsForStorage = payment.methods.map(({ moyen_paiement, montant }) => ({ moyen_paiement, montant }));
    const details = {
      montant_total: Number(reservation.montant_total),
      laundry_price: reservation.laundry_included ? Number(reservation.laundry_price || 0) : 0,
      services_extras: extras,
      modes_paiement: methodsForStorage,
      compte_bancaire: payment.bankAccount,
      montant_cible: payment.amount,
      request_hash: requestHash,
      statut_paiement_apres_operation: paymentStatus,
    };
    const primaryMethod = payment.methods.length === 1 ? payment.methods[0].moyen_paiement : 'MULTI';
    const [inserted] = await conn.query(
      `INSERT INTO reservation_payments
         (reservation_id, montant, montant_encaisse, montant_credit, montant_gratuit,
          moyen_paiement, statut, details, ref_flux_global, idempotency_key, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'ENREGISTRE', ?, ?, ?, ?)`,
      [reservation.id, payment.amount, payment.amountCollected, payment.amountCredit, payment.amountFree,
        primaryMethod, JSON.stringify(details), baseRef, key, createdBy]
    );
    const paymentId = inserted.insertId;

    for (const method of payment.methods) {
      if (['CREDIT', 'GRATUIT'].includes(method.moyen_paiement)) continue;
      const methodRef = `${baseRef}-${method.moyen_paiement}`;
      await conn.query(
        `INSERT INTO financial_transactions
           (client_id, module, type_flux, montant, moyen_paiement, reference_id, ref_flux_global,
            description, statut_sync, created_at)
         VALUES (?, 'HOTEL', 'ENTREE', ?, ?, ?, ?, ?, 'SYNCED', NOW())`,
        [reservation.client_id, method.montant, method.moyen_paiement, reservation.id, methodRef,
          `Encaissement réservation HOTEL #${reservation.id} (opération ${paymentId})`]
      );
    }

    const covered = roundMoney(payment.amountCollected + payment.amountFree);
    const nextCredit = roundMoney(payment.creditBalance);
    await conn.query(
      `UPDATE reservations
          SET montant_paye = montant_paye + ?,
              montant_encaisse = montant_encaisse + ?,
              montant_gratuit = montant_gratuit + ?,
              montant_credit = ?
        WHERE id = ?`,
      [covered, payment.amountCollected, payment.amountFree, nextCredit, reservation.id]
    );

    return {
      reservation_id: reservation.id,
      payment_id: paymentId,
      montant: payment.amount,
      montant_encaisse: payment.amountCollected,
      montant_credit: payment.amountCredit,
      montant_gratuit: payment.amountFree,
      montant_restant: payment.remainingDue,
      statut_paiement: paymentStatus,
      duplicate: false,
    };
}

async function createReservationPayment(reservationId, options = {}) {
  const result = await withTransaction((conn) => applyReservationPaymentTransaction(conn, reservationId, options));
  return { ...result, reservation: await findReservationWithDetails(reservationId) };
}

async function ensureEditableProformaInvoice(reservationId, { syncTotal = false } = {}) {
  return withTransaction(async (conn) => {
    const [[reservation]] = await conn.query(
      'SELECT id, montant_total FROM reservations WHERE id = ? FOR UPDATE',
      [reservationId]
    );
    if (!reservation) return null;

    const [invoiceRows] = await conn.query(
      "SELECT * FROM hotel_invoices WHERE reservation_id = ? AND invoice_type = 'PROFORMA' LIMIT 1 FOR UPDATE",
      [reservationId]
    );
    let invoice = invoiceRows[0];
    if (!invoice) {
      const [[finalInvoice]] = await conn.query(
        "SELECT id FROM hotel_invoices WHERE reservation_id = ? AND invoice_type = 'FINALE' LIMIT 1",
        [reservationId]
      );
      if (finalInvoice) return null;
      const [inserted] = await conn.query(
        `INSERT INTO hotel_invoices (reservation_id, invoice_type, numero, montant_total, statut, editable)
         VALUES (?, 'PROFORMA', ?, ?, 'EMISE', 1)`,
        [reservationId, `PF-${String(reservationId).padStart(6, '0')}`, reservation.montant_total]
      );
      invoice = { id: inserted.insertId, editable: 1 };
      await conn.query(
        `INSERT INTO hotel_invoice_items (invoice_id, description, quantite, prix_unitaire, montant)
         VALUES (?, 'Hébergement', 1, ?, ?)`,
        [invoice.id, reservation.montant_total, reservation.montant_total]
      );
    } else if (syncTotal && Number(invoice.editable)) {
      await conn.query(
        'UPDATE hotel_invoices SET montant_total = ?, updated_at = NOW() WHERE id = ?',
        [reservation.montant_total, invoice.id]
      );
      await conn.query('DELETE FROM hotel_invoice_items WHERE invoice_id = ?', [invoice.id]);
      await conn.query(
        `INSERT INTO hotel_invoice_items (invoice_id, description, quantite, prix_unitaire, montant)
         VALUES (?, 'Hébergement', 1, ?, ?)`,
        [invoice.id, reservation.montant_total, reservation.montant_total]
      );
    }
    return invoice;
  });
}

async function getHotelInvoice(reservationId, invoiceType = null) {
  if (!invoiceType || invoiceType === 'PROFORMA') {
    await ensureEditableProformaInvoice(reservationId);
  }
  const params = [reservationId];
  let where = 'reservation_id = ?';
  if (invoiceType) {
    where += ' AND invoice_type = ?';
    params.push(invoiceType);
  }
  const [invoices] = await pool.query(`SELECT * FROM hotel_invoices WHERE ${where} ORDER BY id DESC`, params);
  for (const invoice of invoices) {
    const [items] = await pool.query('SELECT * FROM hotel_invoice_items WHERE invoice_id = ?', [invoice.id]);
    invoice.items = items;
  }
  return invoiceType ? invoices[0] || null : invoices;
}

async function updateHotelInvoice(reservationId, invoiceId, items) {
  const normalizedItems = items.map((item) => {
    const description = String(item.description || '').trim();
    const quantite = Number(item.quantite);
    const prixUnitaire = roundMoney(Number(item.prix_unitaire));
    if (!description || !Number.isFinite(quantite) || quantite <= 0 || !Number.isFinite(prixUnitaire) || prixUnitaire < 0) {
      throw ApiError.badRequest('Chaque ligne doit avoir une description, une quantité positive et un prix valide.');
    }
    const montant = roundMoney(quantite * prixUnitaire);
    return { description, quantite, prixUnitaire, montant };
  });
  if (!normalizedItems.length) throw ApiError.badRequest('La facture doit contenir au moins une ligne.');
  const total = roundMoney(normalizedItems.reduce((sum, item) => sum + item.montant, 0));

  await withTransaction(async (conn) => {
    const [[reservation]] = await conn.query('SELECT id FROM reservations WHERE id = ? FOR UPDATE', [reservationId]);
    if (!reservation) throw ApiError.notFound('Réservation introuvable.');
    const [[invoice]] = await conn.query(
      'SELECT * FROM hotel_invoices WHERE id = ? AND reservation_id = ? FOR UPDATE',
      [invoiceId, reservationId]
    );
    if (!invoice) throw ApiError.notFound('Facture introuvable.');
    if (invoice.invoice_type !== 'PROFORMA' || Number(invoice.editable) !== 1) {
      throw ApiError.conflict('Cette facture n’est plus modifiable.');
    }

    await conn.query('UPDATE hotel_invoices SET montant_total = ?, updated_at = NOW() WHERE id = ?', [total, invoiceId]);
    await conn.query('DELETE FROM hotel_invoice_items WHERE invoice_id = ?', [invoiceId]);
    for (const item of normalizedItems) {
      await conn.query(
        `INSERT INTO hotel_invoice_items (invoice_id, description, quantite, prix_unitaire, montant)
         VALUES (?, ?, ?, ?, ?)`,
        [invoiceId, item.description, item.quantite, item.prixUnitaire, item.montant]
      );
    }
    await conn.query('UPDATE reservations SET montant_total = ? WHERE id = ?', [total, reservationId]);
  });
  return getHotelInvoice(reservationId, 'PROFORMA');
}

async function finalizeHotelInvoice(conn, reservation) {
  const total = Number(reservation.montant_total || 0);
  const paid = Number(reservation.montant_paye || 0);
  const credit = Math.max(0, total - paid);
  const status = credit > 0 ? 'CREDIT' : 'PAYEE';
  const [existing] = await conn.query(
    `SELECT id FROM hotel_invoices WHERE reservation_id = ? AND invoice_type = 'FINALE' LIMIT 1 FOR UPDATE`,
    [reservation.id]
  );
  let invoiceId = existing[0]?.id;
  if (!invoiceId) {
    const [result] = await conn.query(
      `INSERT INTO hotel_invoices
         (reservation_id, invoice_type, numero, montant_total, montant_paye, montant_credit,
          statut, editable, issued_at)
       VALUES (?, 'FINALE', ?, ?, ?, ?, ?, 0, NOW())`,
      [reservation.id, `FA-${String(reservation.id).padStart(6, '0')}`, total, paid, credit, status]
    );
    invoiceId = result.insertId;
    await conn.query(
      `INSERT INTO hotel_invoice_items (invoice_id, description, quantite, prix_unitaire, montant)
       VALUES (?, 'Hébergement', 1, ?, ?)`,
      [invoiceId, total, total]
    );
  } else {
    await conn.query(
      `UPDATE hotel_invoices SET montant_total = ?, montant_paye = ?, montant_credit = ?, statut = ?, editable = 0, issued_at = COALESCE(issued_at, NOW())
       WHERE id = ?`,
      [total, paid, credit, status, invoiceId]
    );
  }
  await conn.query('UPDATE reservations SET facture_statut = ? WHERE id = ?', [status === 'CREDIT' ? 'CREDIT' : 'FINALE', reservation.id]);
  const [rows] = await conn.query('SELECT * FROM hotel_invoices WHERE id = ?', [invoiceId]);
  return rows[0];
}

// Encaisse ce qui reste dû sur une réservation (montant_total - montant_paye).
// Premier encaissement : réservation complète. Encaissements suivants : uniquement
// les rectifications ajoutées après coup (blanchisserie, transfert, excursion...).
// Chaque encaissement a sa ligne dans reservation_payments ET dans financial_transactions,
// l'historique n'est donc jamais écrasé.
async function recordReservationPayment(reservationId, module = 'HEBERGEMENT', { createdBy = null } = {}) {
  return withTransaction(async (conn) => {
    const [[reservation]] = await conn.query(
      `SELECT id, client_id, montant_total, montant_paye, montant_credit, statut, moyen_paiement,
              laundry_included, laundry_price, services_extras, services_extras_total
         FROM reservations WHERE id = ? FOR UPDATE`,
      [reservationId]
    );
    if (!reservation) throw new Error(`Réservation #${reservationId} introuvable`);
    if (String(reservation.statut || '').toUpperCase() === 'ANNULEE') {
      throw new Error('Cette réservation ne peut plus être encaissée');
    }
    if (Number(reservation.montant_total) <= 0) throw new Error('Montant de réservation invalide');

    const financialModule = String(module || 'HEBERGEMENT').trim().toUpperCase();
    if (!['HEBERGEMENT', 'HOTEL'].includes(financialModule)) {
      throw new Error('Module financier de réservation invalide');
    }

    const due = Math.round((Number(reservation.montant_total) - Number(reservation.montant_paye || 0)) * 100) / 100;
    if (due <= 0) {
      return { reservation_id: reservation.id, montant: 0, est_payee: true };
    }

    // Référence unique : la 1re reprend l'ancien format, les suivantes sont suffixées -R1, -R2...
    const baseRef = `${financialModule}-RESERVATION-${reservation.id}`;
    const [[{ count }]] = await conn.query('SELECT COUNT(*) AS count FROM reservation_payments WHERE reservation_id = ?', [reservation.id]);
    let ref = Number(count) === 0 ? baseRef : `${baseRef}-R${count}`;
    for (let n = Number(count) + 1; ; n += 1) {
      const [[taken]] = await conn.query('SELECT id FROM financial_transactions WHERE ref_flux_global = ? LIMIT 1', [ref]);
      if (!taken) break;
      ref = `${baseRef}-R${n}`;
    }

    const isRectification = Number(reservation.montant_paye || 0) > 0;
    const moyenPaiement = String(reservation.moyen_paiement || 'ESPECES').toUpperCase();
    if (moyenPaiement === 'CREDIT' && Number(reservation.montant_credit || 0) > 0) {
      return { reservation_id: reservation.id, montant: 0, est_payee: false, duplicate: true };
    }
    const amountCredit = moyenPaiement === 'CREDIT' ? due : 0;
    const amountFree = moyenPaiement === 'GRATUIT' ? due : 0;
    const amountCollected = amountCredit || amountFree ? 0 : due;
    if (amountCollected > 0) {
      await conn.query(
        `INSERT INTO financial_transactions
           (client_id, module, type_flux, montant, moyen_paiement, reference_id, ref_flux_global, description, statut_sync, created_at)
         VALUES (?, ?, 'ENTREE', ?, ?, ?, ?, ?, 'SYNCED', NOW())`,
        [reservation.client_id, financialModule, amountCollected, moyenPaiement, reservation.id, ref,
          `${isRectification ? 'Rectification' : 'Encaissement'} réservation ${financialModule.toLowerCase()} #${reservation.id}`]
      );
    }

    let extras = [];
    try { extras = JSON.parse(reservation.services_extras || '[]'); } catch { extras = []; }
    const details = {
      montant_total: Number(reservation.montant_total),
      laundry_price: reservation.laundry_included ? Number(reservation.laundry_price || 0) : 0,
      services_extras: Array.isArray(extras) ? extras : [],
      modes_paiement: [{ moyen_paiement: moyenPaiement, montant: due }],
    };
    await conn.query(
      `INSERT INTO reservation_payments
         (reservation_id, montant, montant_encaisse, montant_credit, montant_gratuit,
          moyen_paiement, statut, details, ref_flux_global, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'ENREGISTRE', ?, ?, ?)`,
      [reservation.id, due, amountCollected, amountCredit, amountFree, moyenPaiement,
        JSON.stringify(details), ref, createdBy]
    );
    const covered = amountCollected + amountFree;
    await conn.query(
      `UPDATE reservations
          SET montant_paye = montant_paye + ?,
              montant_encaisse = montant_encaisse + ?,
              montant_gratuit = montant_gratuit + ?,
              montant_credit = GREATEST(montant_credit - ?, 0) + ?
        WHERE id = ?`,
      [covered, amountCollected, amountFree, covered, amountCredit, reservation.id]
    );

    return {
      reservation_id: reservation.id,
      montant: due,
      montant_encaisse: amountCollected,
      montant_credit: amountCredit,
      montant_gratuit: amountFree,
      est_payee: amountCredit === 0,
    };
  });
}

async function listReservationPayments(reservationId) {
  const [rows] = await pool.query(
    `SELECT p.*, u.nom AS created_by_nom, u.prenom AS created_by_prenom
       FROM reservation_payments p
       LEFT JOIN users u ON u.id_admin = p.created_by
      WHERE p.reservation_id = ?
      ORDER BY p.created_at ASC, p.id ASC`,
    [reservationId]
  );
  return rows.map((row) => {
    let details = null;
    try { details = row.details ? JSON.parse(row.details) : null; } catch { details = null; }
    if (details && typeof details.services_extras === 'string') {
      try { details.services_extras = JSON.parse(details.services_extras); } catch { details.services_extras = []; }
    }
    return {
      ...row,
      montant: Number(row.montant),
      montant_encaisse: Number(row.montant_encaisse || 0),
      montant_credit: Number(row.montant_credit || 0),
      montant_gratuit: Number(row.montant_gratuit || 0),
      details,
    };
  });
}

async function getReservationCollectionReport(startDate, endDate) {
  const [paymentRows] = await pool.query(
    `SELECT p.moyen_paiement, p.montant, p.details
       FROM reservation_payments p
       INNER JOIN reservations r ON r.id = p.reservation_id
      WHERE p.created_at >= ?
        AND p.created_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [startDate, endDate]
  );
  let totalCollected = 0;
  const paymentMethods = {
    ESPECES: 0,
    TPE: 0,
    MVOLA: 0,
    GRATUIT: 0,
    VIREMENT: 0,
    CREDIT: 0,
    ORANGE_MONEY: 0,
    CARTE: 0,
  };

  for (const payment of paymentRows) {
    let details = payment.details;
    if (typeof details === 'string') {
      try {
        details = JSON.parse(details);
      } catch (error) {
        throw new Error(`Détails invalides pour l'encaissement hôtel : ${error.message}`);
      }
    }

    const methods = Array.isArray(details?.modes_paiement) && details.modes_paiement.length > 0
      ? details.modes_paiement
      : [{ moyen_paiement: payment.moyen_paiement, montant: payment.montant }];

    for (const method of methods) {
      const name = String(method?.moyen_paiement || '').trim().toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(paymentMethods, name)) continue;
      const amount = Number(method.montant);
      if (Number.isFinite(amount) && amount > 0) {
        paymentMethods[name] += amount;
        if (!['CREDIT', 'GRATUIT'].includes(name)) totalCollected += amount;
      }
    }
  }

  return {
    startDate,
    endDate,
    totalCollected,
    paymentMethods,
  };
}

// Check-in : crée le séjour, passe la réservation en cours et prépare la
// facture d'hébergement. Le règlement reste une étape distincte après
// l'arrivée du client.
async function checkIn(reservationId) {
  return withTransaction(async (conn) => {
    const [resRows] = await conn.query('SELECT * FROM reservations WHERE id = ? FOR UPDATE', [reservationId]);
    const reservation = resRows[0];
    if (!reservation) throw new Error(`Réservation #${reservationId} introuvable`);

    if (String(reservation.statut || '').toUpperCase() !== 'CONFIRMEE') {
      throw new Error('Seule une réservation confirmée peut être enregistrée en check-in');
    }

    const [activeStays] = await conn.query(
      'SELECT id FROM stays WHERE reservation_id = ? AND checkout_at IS NULL FOR UPDATE',
      [reservationId]
    );
    if (activeStays.length) throw new Error('Cette réservation possède déjà un séjour en cours');

    const [result] = await conn.query(
      'INSERT INTO stays (reservation_id, checkin_at) VALUES (?, NOW())',
      [reservationId]
    );
    await conn.query('UPDATE reservations SET statut = "EN_COURS" WHERE id = ?', [reservationId]);
    await conn.query('UPDATE rooms SET statut = "OCCUPEE" WHERE id = ?', [reservation.room_id]);
    await conn.query(
      `INSERT INTO room_status_history (room_id, ancien_statut, nouveau_statut, changed_at)
       VALUES (?, 'RESERVEE', 'OCCUPEE', NOW())`,
      [reservation.room_id]
    );

    const total = Number(reservation.montant_total || 0);
    const [invoiceRows] = await conn.query(
      `SELECT * FROM hotel_invoices WHERE reservation_id = ? AND invoice_type = 'PROFORMA' LIMIT 1 FOR UPDATE`,
      [reservationId]
    );
    const invoice = invoiceRows[0] || null;
    if (invoice) {
      await conn.query(
        `UPDATE hotel_invoices SET montant_total = ?, statut = 'EMISE', editable = 1, updated_at = NOW() WHERE id = ?`,
        [total, invoice.id]
      );
      await conn.query('UPDATE reservations SET facture_statut = "PROFORMA" WHERE id = ?', [reservationId]);
    }

    const [stay] = await conn.query('SELECT * FROM stays WHERE id = ?', [result.insertId]);
    return { ...stay[0], invoice };
  });
}

// Check-out : clôture le séjour, termine la réservation et libère la chambre.
async function checkOut(stayId) {
  return withTransaction(async (conn) => {
    const [stayRows] = await conn.query('SELECT s.*, r.room_id, r.id as reservation_id, r.client_id, r.montant_total FROM stays s JOIN reservations r ON r.id = s.reservation_id WHERE s.id = ?', [stayId]);
    const stay = stayRows[0];
    if (!stay) throw new Error(`Séjour #${stayId} introuvable`);

    await conn.query('UPDATE stays SET checkout_at = NOW() WHERE id = ?', [stayId]);
    await conn.query('UPDATE reservations SET statut = "TERMINEE" WHERE id = ?', [stay.reservation_id]);
    await conn.query('UPDATE rooms SET statut = "LIBRE" WHERE id = ?', [stay.room_id]);
    await conn.query(
      `INSERT INTO room_status_history (room_id, ancien_statut, nouveau_statut, changed_at)
       VALUES (?, 'OCCUPEE', 'LIBRE', NOW())`,
      [stay.room_id]
    );

    const montant = Number(stay.montant_total) || 0;
    const [[payment]] = await conn.query(
      'SELECT COALESCE(montant_paye, 0) AS montant_paye FROM reservations WHERE id = ?',
      [stay.reservation_id]
    );
    const invoice = await finalizeHotelInvoice(conn, {
      id: stay.reservation_id,
      montant_total: montant,
      montant_paye: payment.montant_paye,
    });

    const [updated] = await conn.query('SELECT * FROM stays WHERE id = ?', [stayId]);
    return { ...updated[0], invoice };
  });
}

function normalizeUsedProducts(value) {
  let items = value;
  if (typeof items === 'string') {
    try { items = JSON.parse(items || '[]'); } catch { items = []; }
  }
  if (!Array.isArray(items)) return [];
  const normalized = items.map((item) => ({
    product_id: Number(item?.product_id),
    quantity: Number(item?.quantity),
  }));
  if (normalized.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0 || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
    throw new Error('Chaque produit utilisé doit avoir un identifiant valide et une quantité positive');
  }
  return normalized;
}

async function refreshRoomOperationalStatus(conn, roomId) {
  if (!roomId) return;
  const [[maintenance]] = await conn.query(
    "SELECT COUNT(*) AS total FROM room_maintenance WHERE room_id = ? AND statut IN ('OUVERT','EN_COURS')",
    [roomId]
  );
  const [[stay]] = await conn.query(
    `SELECT COUNT(*) AS total FROM stays s
     JOIN reservations r ON r.id = s.reservation_id
     WHERE r.room_id = ? AND s.checkout_at IS NULL AND r.statut IN ('CHECKED_IN','EN_COURS')`,
    [roomId]
  );
  const [[housekeeping]] = await conn.query(
    "SELECT COUNT(*) AS total FROM housekeeping_tasks WHERE room_id = ? AND statut = 'EN_COURS'",
    [roomId]
  );
  const [[room]] = await conn.query('SELECT statut FROM rooms WHERE id = ? FOR UPDATE', [roomId]);
  const nextStatus = Number(stay.total) > 0
    ? 'OCCUPEE'
    : room?.statut === 'RESERVEE'
      ? 'RESERVEE'
      : Number(maintenance.total) > 0
        ? 'MAINTENANCE'
        : Number(housekeeping.total) > 0
          ? 'NETTOYAGE'
          : 'LIBRE';
  if (room && room.statut !== nextStatus) {
    await conn.query('UPDATE rooms SET statut = ? WHERE id = ?', [nextStatus, roomId]);
    await conn.query(
      'INSERT INTO room_status_history (room_id, ancien_statut, nouveau_statut, changed_at) VALUES (?, ?, ?, NOW())',
      [roomId, room.statut, nextStatus]
    );
  }
}

async function saveOperationalRecord({ table, fields, id = null, data, stockField, sourceModule, referenceLabel, statusField }) {
  return withTransaction(async (conn) => {
    let existing = null;
    if (id) {
      const [rows] = await conn.query(`SELECT * FROM ${table} WHERE id = ? FOR UPDATE`, [id]);
      existing = rows[0];
      if (!existing) throw new Error(`${table} #${id} introuvable`);
    }

    const payload = { ...data };
    const usedSupplied = Object.prototype.hasOwnProperty.call(payload, stockField);
    const usedProducts = normalizeUsedProducts(usedSupplied ? payload[stockField] : existing?.[stockField]);
    if (usedSupplied) payload[stockField] = usedProducts;
    if (statusField === 'statut' && payload.statut === 'TERMINE' && !existing) {
      payload.completed_at = new Date();
    }
    if (statusField === 'statut' && payload.statut === 'TERMINE' && existing && table === 'room_maintenance') {
      payload.date_resolution = existing.date_resolution || new Date();
    }
    if (statusField === 'statut' && payload.statut === 'TERMINE' && existing && table === 'housekeeping_tasks') {
      payload.completed_at = existing.completed_at || new Date();
    }

    const columns = fields.filter((field) => payload[field] !== undefined);
    const values = columns.map((field) => {
      const value = payload[field];
      if (field === stockField && Array.isArray(value)) return JSON.stringify(value);
      if (value instanceof Date) return value;
      if (value === '') return null;
      return value;
    });
    let recordId = id;
    if (existing) {
      if (columns.length) {
        await conn.query(
          `UPDATE ${table} SET ${columns.map((field) => `\`${field}\` = ?`).join(', ')} WHERE id = ?`,
          [...values, id]
        );
      }
    } else {
      if (!columns.length) throw new Error(`Aucun champ valide fourni pour ${table}`);
      const [inserted] = await conn.query(
        `INSERT INTO ${table} (${columns.map((field) => `\`${field}\``).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        values
      );
      recordId = inserted.insertId;
    }

    const [currentRows] = await conn.query(`SELECT * FROM ${table} WHERE id = ?`, [recordId]);
    const current = currentRows[0];
    const completing = current?.statut === 'TERMINE' && !existing?.stock_deducted_at;
    if (completing && usedProducts.length) {
      for (const item of usedProducts) {
        await stockModel.recordMovement({
          productId: item.product_id,
          locationId: 5,
          type: 'SORTIE',
          quantite: item.quantity,
          sourceModule,
          referenceId: recordId,
          motif: `${referenceLabel} - ${current.type_tache || current.type_intervention || 'tâche'}`,
          allowNegative: false,
          conn,
        });
      }
      await conn.query(`UPDATE ${table} SET stock_deducted_at = NOW() WHERE id = ?`, [recordId]);
    }
    if (existing?.stock_deducted_at && usedSupplied) {
      const prior = normalizeUsedProducts(existing[stockField]);
      if (JSON.stringify(prior) !== JSON.stringify(usedProducts)) {
        throw new Error('Les produits ne peuvent plus être modifiés après leur déduction du stock');
      }
    }

    await refreshRoomOperationalStatus(conn, current.room_id);
    const [savedRows] = await conn.query(`SELECT * FROM ${table} WHERE id = ?`, [recordId]);
    return savedRows[0];
  });
}

async function saveMaintenance(id, data) {
  return saveOperationalRecord({
    table: 'room_maintenance',
    fields: RoomMaintenance.fields,
    id,
    data,
    stockField: 'materials_used',
    sourceModule: 'MAINTENANCE',
    referenceLabel: 'Maintenance',
    statusField: 'statut',
  });
}

async function saveHousekeepingTask(id, data) {
  return saveOperationalRecord({
    table: 'housekeeping_tasks',
    fields: [...HousekeepingTasks.fields, 'exceptional_details'],
    id,
    data,
    stockField: 'products_used',
    sourceModule: 'MENAGE',
    referenceLabel: 'Ménage',
    statusField: 'statut',
  });
}

async function deleteOperationalRecord(table, id) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(`SELECT room_id FROM ${table} WHERE id = ? FOR UPDATE`, [id]);
    if (!rows[0]) throw new Error(`${table} #${id} introuvable`);
    await conn.query(`DELETE FROM ${table} WHERE id = ?`, [id]);
    await refreshRoomOperationalStatus(conn, rows[0].room_id);
    return true;
  });
}

async function deleteMaintenance(id) {
  return deleteOperationalRecord('room_maintenance', id);
}

async function deleteHousekeepingTask(id) {
  return deleteOperationalRecord('housekeeping_tasks', id);
}

// Les statuts et déductions sont traités comme une seule opération atomique.
async function updateMaintenanceStatus(id, statut, materialsUsed = undefined) {
  return saveMaintenance(id, { statut, ...(materialsUsed === undefined ? {} : { materials_used: materialsUsed }) });
}

// Statistiques agrégées des maintenances
async function getMaintenanceStats() {
  const [totals] = await pool.query(
    `SELECT COUNT(*) AS total, COALESCE(SUM(cout), 0) AS cout_total FROM room_maintenance`
  );
  const [parStatut] = await pool.query(
    `SELECT statut, COUNT(*) AS total, COALESCE(SUM(cout), 0) AS cout_total
     FROM room_maintenance GROUP BY statut`
  );
  const [parType] = await pool.query(
    `SELECT type_intervention, COUNT(*) AS total, COALESCE(SUM(cout), 0) AS cout_total
     FROM room_maintenance GROUP BY type_intervention`
  );
  return {
    total: totals[0].total,
    cout_total: totals[0].cout_total,
    par_statut: parStatut,
    par_type_intervention: parType,
  };
}

// Statistiques agrégées des réservations (avec montant réel encaissé)
async function getReservationStats() {
  const [totals] = await pool.query(
    `SELECT COUNT(*) AS total, COALESCE(SUM(montant_total), 0) AS montant_total,
            COALESCE(AVG(montant_total), 0) AS montant_moyen
     FROM reservations`
  );
  const [financeTotals] = await pool.query(
    `SELECT COALESCE(SUM(ft.montant), 0) AS montant_encaisse
     FROM financial_transactions ft
     INNER JOIN reservations r ON ft.reference_id = r.id
       AND (ft.ref_flux_global IN (
         CONCAT('HEBERGEMENT-RESERVATION-', r.id),
         CONCAT('HOTEL-RESERVATION-', r.id)
       ) OR ft.ref_flux_global LIKE CONCAT('%RESERVATION-', r.id, '-R%'))
     WHERE ft.type_flux = 'ENTREE'
       AND UPPER(COALESCE(ft.moyen_paiement, '')) NOT IN ('CREDIT', 'GRATUIT')`
  );
  const [parStatut] = await pool.query(
    `SELECT statut, COUNT(*) AS total, COALESCE(SUM(montant_total), 0) AS montant_total
     FROM reservations GROUP BY statut`
  );
  return {
    total: totals[0].total,
    montant_total: totals[0].montant_total,
    montant_moyen: totals[0].montant_moyen,
    montant_encaisse: financeTotals[0].montant_encaisse,
    par_statut: parStatut,
  };
}

async function recordHotelPlanningHistory(entry) {
  const {
    action, reservationId = null, roomId = null, oldRoomId = null,
    oldDateArrivee = null, oldDateDepart = null,
    newDateArrivee = null, newDateDepart = null,
    oldStatus = null, newStatus = null, reason, changedBy = null,
  } = entry;

  await pool.query(
    `INSERT INTO hotel_planning_history
      (action, reservation_id, room_id, old_room_id, old_date_arrivee, old_date_depart,
       new_date_arrivee, new_date_depart, old_status, new_status, reason, changed_by, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [action, reservationId, roomId, oldRoomId, oldDateArrivee, oldDateDepart,
      newDateArrivee, newDateDepart, oldStatus, newStatus, reason, changedBy]
  );
}

async function listHotelPlanningHistory(limit = 100) {
  const safeLimit = Math.min(5000, Math.max(1, Number(limit) || 100));

  const [rows] = await pool.query(
    `SELECT h.*, current_room.numero AS room_numero, previous_room.numero AS old_room_numero,
            u.nom AS changed_by_nom, u.prenom AS changed_by_prenom,
            c.nom AS client_nom, c.prenom AS client_prenom
       FROM hotel_planning_history h
       LEFT JOIN rooms current_room ON current_room.id = h.room_id
       LEFT JOIN rooms previous_room ON previous_room.id = h.old_room_id
       LEFT JOIN users u ON u.id_admin = h.changed_by
       LEFT JOIN reservations r ON r.id = h.reservation_id
       LEFT JOIN clients c ON c.id = r.client_id
      ORDER BY h.changed_at DESC, h.id DESC
      LIMIT ?`,
    [safeLimit]
  );

  return rows;
}

async function deleteHotelPlanningHistory(id) {
  const [result] = await pool.query(
    'DELETE FROM hotel_planning_history WHERE id = ?',
    [id]
  );

  if (!result.affectedRows) {
    throw new Error('Entrée d’historique introuvable.');
  }

  return { id: Number(id), deleted: true };
}

// Mise à jour atomique du statut et de son historique.
async function updateRoomStatus(id, statut, reason = '', changedBy = null) {
  return withTransaction(async (conn) => {
    const [existingRows] = await conn.query(
      'SELECT * FROM rooms WHERE id = ? FOR UPDATE',
      [id]
    );

    const existing = existingRows[0];
    if (!existing) throw new Error(`Chambre #${id} introuvable`);

    const ancienStatut = existing.statut;
    if (ancienStatut === statut) return existing;

    const [reservations] = await conn.query(
      `SELECT id FROM reservations
       WHERE room_id = ?
       AND COALESCE(statut, '') NOT IN ('TERMINEE', 'ANNULEE', 'NO_SHOW')
       LIMIT 1`,
      [id]
    );

    if (reservations.length) {
      const error = new Error(
        'Le statut ne peut pas être modifié car cette chambre est liée à une réservation.'
      );
      error.statusCode = 409;
      throw error;
    }

    await conn.query(
      'UPDATE rooms SET statut = ? WHERE id = ?',
      [statut, id]
    );

    await conn.query(
      `INSERT INTO room_status_history
       (room_id, ancien_statut, nouveau_statut, commentaire, changed_by, changed_at)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [id, ancienStatut, statut, reason || null, changedBy]
    );

    await conn.query(
      `INSERT INTO hotel_planning_history
       (action, room_id, old_status, new_status, reason, changed_by, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [
        statut === 'MAINTENANCE' ? 'ROOM_MAINTENANCE'
          : statut === 'HORS_SERVICE' ? 'ROOM_BLOCK' : 'ROOM_STATUS',
        id, ancienStatut, statut,
        reason || 'Changement de statut', changedBy
      ]
    );

    const [updatedRows] = await conn.query(
      'SELECT * FROM rooms WHERE id = ?',
      [id]
    );

    return updatedRows[0];
  });
}

// Récupère un équipement par son code
async function getEquipmentByCode(code) {
  const [rows] = await pool.query('SELECT * FROM equipments WHERE code = ?', [code]);
  if (!rows[0]) throw new Error(`Équipement de code "${code}" introuvable`);
  return rows[0];
}

// Liste des catégories d'équipements distinctes
async function getEquipmentCategories() {
  const [rows] = await pool.query(
    `SELECT DISTINCT categorie FROM equipments
     WHERE categorie IS NOT NULL AND categorie != '' ORDER BY categorie`
  );
  return rows.map((r) => r.categorie);
}

// Statistiques agrégées des équipements
async function getEquipmentStats() {
  const [totals] = await pool.query('SELECT COUNT(*) AS total FROM equipments');
  const [parCategorie] = await pool.query(
    `SELECT COALESCE(categorie, 'NON_CATEGORISE') AS categorie, COUNT(*) AS total
     FROM equipments GROUP BY categorie`
  );
  const [parStatutInstallation] = await pool.query(
    `SELECT statut, COUNT(*) AS total FROM room_equipments GROUP BY statut`
  );
  return {
    total_equipments: totals[0].total,
    par_categorie: parCategorie,
    installations_par_statut: parStatutInstallation,
  };
}

// Met à jour uniquement le statut d'un équipement installé dans une chambre
async function updateRoomEquipmentStatus(id, statut) {
  const [existing] = await pool.query('SELECT * FROM room_equipments WHERE id = ?', [id]);
  if (!existing[0]) throw new Error(`Équipement de chambre #${id} introuvable`);
  
  await pool.query('UPDATE room_equipments SET statut = ? WHERE id = ?', [statut, id]);
  
  const [updated] = await pool.query('SELECT * FROM room_equipments WHERE id = ?', [id]);
  return updated[0];
}

// Statistiques agrégées sur le parc de chambres
async function getRoomStats() {
  const [totals] = await pool.query('SELECT COUNT(*) AS total FROM rooms');
  const [parStatut] = await pool.query('SELECT statut, COUNT(*) AS total FROM rooms GROUP BY statut');
  const [parType] = await pool.query(
    `SELECT rt.nom AS room_type, COUNT(r.id) AS total
     FROM rooms r JOIN room_types rt ON rt.id = r.room_type_id
     GROUP BY rt.nom`
  );
  const total = totals[0].total;
  const occupees = parStatut.find((r) => r.statut === 'OCCUPEE')?.total || 0;
  const tauxOccupation = total > 0 ? Number((occupees / total).toFixed(4)) : 0;
  return {
    total,
    taux_occupation: tauxOccupation,
    par_statut: parStatut,
    par_type: parType,
  };
}

// Met à jour uniquement le statut d'une tâche de housekeeping
async function updateHousekeepingStatus(id, statut, productsUsed = null) {
  return saveHousekeepingTask(id, {
    statut,
    ...(productsUsed === null ? {} : { products_used: productsUsed }),
  });
}

// Statistiques agrégées des tâches de housekeeping
async function getHousekeepingStats() {
  const [totals] = await pool.query('SELECT COUNT(*) AS total FROM housekeeping_tasks');
  const [parStatut] = await pool.query(
    'SELECT statut, COUNT(*) AS total FROM housekeeping_tasks GROUP BY statut'
  );
  const [parType] = await pool.query(
    'SELECT type_tache, COUNT(*) AS total FROM housekeeping_tasks GROUP BY type_tache'
  );
  return {
    total: totals[0].total,
    par_statut: parStatut,
    par_type_tache: parType,
  };
}

async function availableRooms({ typeId } = {}) {
  let sql = `SELECT * FROM rooms WHERE statut = 'LIBRE'`;
  const params = [];
  if (typeId) {
    sql += ' AND room_type_id = ?';
    params.push(typeId);
  }
  const [rows] = await pool.query(sql, params);
  return rows;
}

// --- Minibar Stock Management ---

// Transfer stock from source location (restaurant/bar) to hotel minibar location
async function transferStockToMinibar({ productId, sourceLocationId, quantity, roomId, userId }) {
  if (!Number.isInteger(Number(quantity)) || Number(quantity) <= 0) {
    throw new Error('La quantité transférée doit être un nombre entier positif');
  }
  return withTransaction(async (conn) => {
    // Check if there's enough stock in source location
    const [sourceStock] = await conn.query(
      'SELECT quantite FROM stocks WHERE product_id = ? AND location_id = ? FOR UPDATE',
      [productId, sourceLocationId]
    );

    if (!sourceStock[0] || sourceStock[0].quantite < quantity) {
      throw new Error('Stock insuffisant dans la source');
    }

    // Deduct from source location
    await conn.query(
      'UPDATE stocks SET quantite = quantite - ? WHERE product_id = ? AND location_id = ?',
      [quantity, productId, sourceLocationId]
    );

    // Add to hotel location (location_id = 5 for Hotel)
    const [hotelStock] = await conn.query(
      'SELECT quantite FROM stocks WHERE product_id = ? AND location_id = 5 FOR UPDATE',
      [productId]
    );

    if (hotelStock[0]) {
      await conn.query(
        'UPDATE stocks SET quantite = quantite + ? WHERE product_id = ? AND location_id = 5',
        [quantity, productId]
      );
    } else {
      await conn.query(
        'INSERT INTO stocks (product_id, location_id, quantite) VALUES (?, 5, ?)',
        [productId, quantity]
      );
    }

    // Record stock movement
    await conn.query(
      `INSERT INTO stock_movements (product_id, location_id, type_mouvement, quantite, source_module, reference_id, created_at)
       VALUES (?, 5, 'ENTREE', ?, 'MINIBAR', ?, NOW())`,
      [productId, quantity, roomId]
    );

    // Record stock movement from source
    await conn.query(
      `INSERT INTO stock_movements (product_id, location_id, type_mouvement, quantite, source_module, reference_id, created_at)
       VALUES (?, ?, 'SORTIE', ?, 'MINIBAR', ?, NOW())`,
      [productId, sourceLocationId, quantity, roomId]
    );

    return { success: true, message: 'Stock transféré avec succès' };
  });
}

// Handle minibar consumption with stock movement tracking
async function handleMinibarConsumption({ roomId, productId, quantity, clientId, price }) {
  if (!Number.isInteger(Number(quantity)) || Number(quantity) <= 0) {
    throw new Error('La quantité consommée doit être un nombre entier positif');
  }
  return withTransaction(async (conn) => {
    // Check if product exists in room minibar
    const [minibarItem] = await conn.query(
      'SELECT quantite FROM room_minibar WHERE room_id = ? AND product_id = ? FOR UPDATE',
      [roomId, productId]
    );

    if (!minibarItem[0] || minibarItem[0].quantite < quantity) {
      throw new Error('Stock insuffisant dans le minibar');
    }

    // Deduct from room minibar
    await conn.query(
      'UPDATE room_minibar SET quantite = quantite - ? WHERE room_id = ? AND product_id = ?',
      [quantity, roomId, productId]
    );

    // Deduct from hotel stock location
    await conn.query(
      'UPDATE stocks SET quantite = quantite - ? WHERE product_id = ? AND location_id = 5',
      [quantity, productId]
    );

    // Record consumption
    const montant = quantity * price;
    const [consumption] = await conn.query(
      `INSERT INTO minibar_consumptions (room_id, client_id, product_id, quantite, prix_unitaire, montant, facturee, consumed_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, NOW())`,
      [roomId, clientId, productId, quantity, price, montant]
    );

    // Record stock movement
    await conn.query(
      `INSERT INTO stock_movements (product_id, location_id, type_mouvement, quantite, source_module, reference_id, created_at)
       VALUES (?, 5, 'SORTIE', ?, 'MINIBAR_CONSUMPTION', ?, NOW())`,
      [productId, quantity, consumption.insertId]
    );

    // A minibar consumption is charged to the guest and therefore belongs in
    // the Hotel revenue stream without needing a manual Finance operation.
    await conn.query(
      `INSERT IGNORE INTO financial_transactions
         (client_id, module, type_flux, montant, reference_id, ref_flux_global, description, statut_sync, created_at)
       VALUES (?, 'HOTEL', 'ENTREE', ?, ?, ?, ?, 'SYNCED', NOW())`,
      [clientId, montant, consumption.insertId, `HOTEL-MINIBAR-${consumption.insertId}`, `Consommation minibar #${consumption.insertId}`]
    );

    const [rows] = await conn.query(
      'SELECT * FROM minibar_consumptions WHERE id = ?',
      [consumption.insertId]
    );
    return rows[0];
  });
}

// Get minibar items with low stock alerts
async function getMinibarWithAlerts() {
  const [rows] = await pool.query(`
    SELECT rm.*, p.nom as product_nom, p.prix_vente, r.numero as room_numero,
           CASE WHEN rm.quantite <= rm.seuil_alerte THEN 1 ELSE 0 END as alert
    FROM room_minibar rm
    JOIN products p ON rm.product_id = p.id
    JOIN rooms r ON rm.room_id = r.id
    ORDER BY alert DESC, r.numero, p.nom
  `);
  return rows;
}

// Get only low stock minibar items for notifications
async function getLowStockMinibarItems() {
  const [rows] = await pool.query(`
    SELECT rm.*, p.nom as product_nom, p.prix_vente, r.numero as room_numero
    FROM room_minibar rm
    JOIN products p ON rm.product_id = p.id
    JOIN rooms r ON rm.room_id = r.id
    WHERE rm.quantite <= rm.seuil_alerte
    ORDER BY rm.quantite ASC, r.numero, p.nom
  `);
  return rows;
}

// Restock minibar from hotel stock location
async function restockMinibar({ roomId, productId, quantity, userId }) {
  if (!Number.isInteger(Number(quantity)) || Number(quantity) <= 0) {
    throw new Error('La quantité réapprovisionnée doit être un nombre entier positif');
  }
  return withTransaction(async (conn) => {
    // Check hotel stock
    const [hotelStock] = await conn.query(
      'SELECT quantite FROM stocks WHERE product_id = ? AND location_id = 5 FOR UPDATE',
      [productId]
    );

    if (!hotelStock[0] || hotelStock[0].quantite < quantity) {
      throw new Error('Stock insuffisant dans le stock hôtel');
    }

    // Deduct from hotel stock
    await conn.query(
      'UPDATE stocks SET quantite = quantite - ? WHERE product_id = ? AND location_id = 5',
      [quantity, productId]
    );

    // Add to room minibar
    const [minibarItem] = await conn.query(
      'SELECT quantite FROM room_minibar WHERE room_id = ? AND product_id = ? FOR UPDATE',
      [roomId, productId]
    );

    if (minibarItem[0]) {
      await conn.query(
        'UPDATE room_minibar SET quantite = quantite + ? WHERE room_id = ? AND product_id = ?',
        [quantity, roomId, productId]
      );
    } else {
      await conn.query(
        'INSERT INTO room_minibar (room_id, product_id, quantite, seuil_alerte) VALUES (?, ?, ?, 1)',
        [roomId, productId, quantity]
      );
    }

    // Record stock movement
    await conn.query(
      `INSERT INTO stock_movements (product_id, location_id, type_mouvement, quantite, source_module, reference_id, created_at)
       VALUES (?, 5, 'SORTIE', ?, 'MINIBAR_RESTOCK', ?, NOW())`,
      [productId, quantity, roomId]
    );

    return { success: true, message: 'Minibar réapprovisionné avec succès' };
  });
}

module.exports = {
  RoomTypes, Rooms, Equipments, RoomEquipments, RoomMaintenance, RoomMinibar,
  RoomStatusHistory, Reservations, ReservationGuests, Stays, HousekeepingTasks, MaintenanceWorkers,
  LostAndFound, MinibarConsumptions,
  isRoomAvailable, createReservationWithGuests, validateReservationDiscount, recordReservationPayment,
  createReservationPayment, applyReservationPaymentTransaction, listReservationPayments, getReservationCollectionReport, getHotelInvoice, updateHotelInvoice, checkIn, checkOut, availableRooms,
  updateMaintenanceStatus, getMaintenanceStats, getReservationStats,
  updateRoom, updateRoomStatus, getEquipmentByCode, getEquipmentCategories, getEquipmentStats,
  recordHotelPlanningHistory, listHotelPlanningHistory, deleteHotelPlanningHistory,
  updateRoomEquipmentStatus, getRoomStats, saveMaintenance, saveHousekeepingTask,
  deleteMaintenance, deleteHousekeepingTask, updateHousekeepingStatus, getHousekeepingStats,
  transferStockToMinibar, handleMinibarConsumption, getMinibarWithAlerts, getLowStockMinibarItems, restockMinibar,
  findReservationsWithUserDetails,
};
