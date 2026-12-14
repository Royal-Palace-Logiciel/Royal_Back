// routes/hebergementRoutes.js
const express = require('express');
const ctrl = require('../controllers/hebergementController');
const { createCrudRouter } = require('./routeFactory');
const { requireAuth, requireRole } = require('../middlewares/auth');

const router = express.Router();
router.use(requireAuth);
const adminOnly = requireRole('admin');
const managementRoles = requireRole('admin', 'manager');
const hotelServiceRoles = requireRole('admin', 'manager', 'receptioniste');
const cashierRoles = requireRole('admin', 'manager', 'caisse', 'caissier', 'receptioniste');
const housekeepingRoles = requireRole('admin', 'manager', 'housekeeping');
const stockRoles = requireRole('admin', 'manager', 'stock_manager');
const hotelRoomReadRoles = requireRole('admin', 'manager', 'caisse', 'caissier', 'receptioniste', 'housekeeping', 'stock_manager');
const hotelMaintenanceReadRoles = requireRole('admin', 'manager', 'receptioniste', 'housekeeping');
const hotelAssetReadRoles = requireRole('admin', 'manager', 'housekeeping', 'stock_manager');

router.get('/room-types', hotelServiceRoles, ctrl.roomTypesCrud.list);
router.get('/room-types/:id', hotelServiceRoles, ctrl.roomTypesCrud.getOne);
router.put('/room-types/:id', managementRoles, ctrl.updateRoomTypeHandler);
router.use('/room-types', managementRoles, createCrudRouter(ctrl.roomTypesCrud));

router.get('/rooms/available', hotelServiceRoles, ctrl.availableRoomsHandler);              // GET /api/hebergement/rooms/available
router.get('/rooms/availability', hotelServiceRoles, ctrl.availabilityHandler);             // GET /api/hebergement/rooms/availability?room_id=&date_arrivee=&date_depart=
router.get('/rooms/stats', hotelServiceRoles, ctrl.roomStatsHandler);                       // GET /api/hebergement/rooms/stats
router.get('/rooms', hotelRoomReadRoles, ctrl.roomsCrud.list);
router.get('/rooms/:id', hotelRoomReadRoles, ctrl.roomsCrud.getOne);
router.put('/rooms/:id/status', requireRole('admin', 'manager', 'receptioniste', 'housekeeping'), ctrl.updateRoomStatusHandler); // PUT /api/hebergement/rooms/:id/status
router.put('/rooms/:id', hotelServiceRoles, ctrl.updateRoomHandler);
router.use('/rooms', hotelServiceRoles, createCrudRouter(ctrl.roomsCrud));
router.get('/planning/history', managementRoles, ctrl.planningHistoryHandler);
router.delete('/planning/history/:id', adminOnly, ctrl.deletePlanningHistoryHandler);

router.get('/equipments/categories', hotelAssetReadRoles, ctrl.equipmentCategoriesHandler);   // GET /api/hebergement/equipments/categories
router.get('/equipments/stats', hotelAssetReadRoles, ctrl.equipmentStatsHandler);             // GET /api/hebergement/equipments/stats
router.get('/equipments/code/:code', hotelAssetReadRoles, ctrl.equipmentByCodeHandler);       // GET /api/hebergement/equipments/code/:code
router.get('/equipments', hotelAssetReadRoles, ctrl.equipmentsCrud.list);
router.get('/equipments/:id', hotelAssetReadRoles, ctrl.equipmentsCrud.getOne);
router.post('/equipments', stockRoles, ctrl.createEquipmentHandler);                  // POST /api/hebergement/equipments (custom handler for stock integration)
router.put('/equipments/:id', stockRoles, ctrl.updateEquipmentHandler);              // PUT /api/hebergement/equipments/:id (custom handler for stock integration)
router.use('/equipments', stockRoles, createCrudRouter(ctrl.equipmentsCrud));
router.get('/room-equipments', hotelAssetReadRoles, ctrl.roomEquipmentsCrud.list);
router.get('/room-equipments/:id', hotelAssetReadRoles, ctrl.roomEquipmentsCrud.getOne);
router.put('/room-equipments/:id/status', stockRoles, ctrl.updateRoomEquipmentStatusHandler); // PUT /api/hebergement/room-equipments/:id/status
router.use('/room-equipments', stockRoles, createCrudRouter(ctrl.roomEquipmentsCrud));
router.get('/room-maintenance/stats', hotelMaintenanceReadRoles, ctrl.maintenanceStatsHandler);            // GET /api/hebergement/room-maintenance/stats
router.put('/room-maintenance/:id/status', housekeepingRoles, ctrl.updateMaintenanceStatusHandler); // PUT /api/hebergement/room-maintenance/:id/status
router.get('/room-maintenance', hotelMaintenanceReadRoles, ctrl.roomMaintenanceCrud.list);
router.get('/room-maintenance/:id', hotelMaintenanceReadRoles, ctrl.roomMaintenanceCrud.getOne);
router.post('/room-maintenance', housekeepingRoles, ctrl.createMaintenanceHandler);
router.use('/room-maintenance', housekeepingRoles, createCrudRouter(ctrl.roomMaintenanceCrud));
router.use('/maintenance-workers', housekeepingRoles, createCrudRouter(ctrl.maintenanceWorkersCrud));
router.use('/room-minibar', stockRoles, createCrudRouter(ctrl.roomMinibarCrud));
router.use('/room-status-history', managementRoles, createCrudRouter(ctrl.roomStatusHistoryCrud));

router.post('/reservations', hotelServiceRoles, ctrl.createReservationHandler);             // POST /api/hebergement/reservations (avec accompagnants)
router.post('/reservations/:id/cancel', hotelServiceRoles, ctrl.cancelReservationHandler);
router.post('/reservations/:id/validate-discount', managementRoles, ctrl.validateReservationDiscountHandler);
router.post('/reservations/:id/payments', cashierRoles, ctrl.createReservationPaymentHandler); // POST encaissement partiel/multi-modes
router.get('/reservations/:id/payments', cashierRoles, ctrl.reservationPaymentsHandler);   // GET /api/hebergement/reservations/:id/payments
router.get('/reservations/:reservationId/invoices', cashierRoles, ctrl.hotelInvoiceHandler);
router.put('/reservations/:reservationId/invoices/:invoiceId', managementRoles, ctrl.updateHotelInvoiceHandler);
router.get('/reservations/stats', cashierRoles, ctrl.reservationStatsHandler);         // GET /api/hebergement/reservations/stats
router.get('/reservations/history', hotelServiceRoles, ctrl.getHotelHistoryHandler);          // GET /api/hebergement/reservations/history?user_id=&start_date=&end_date=&statut=
router.get('/reservations/reports/collections', cashierRoles, ctrl.reservationCollectionReportHandler);
router.post('/reservations/reports/collections', cashierRoles, ctrl.saveReservationCollectionReportHandler);
router.get('/users', ctrl.getUsersHandler);                              // GET /api/hebergement/users
router.delete('/reservations/:id', adminOnly, ctrl.reservationsCrud.remove);
router.get('/reservations', cashierRoles, ctrl.reservationsCrud.list);
router.get('/reservations/:id', cashierRoles, ctrl.reservationsCrud.getOne);
router.put('/reservations/:id', hotelServiceRoles, ctrl.reservationsCrud.update);
router.use('/reservations', hotelServiceRoles, createCrudRouter(ctrl.reservationsCrud));
router.use('/reservation-guests', hotelServiceRoles, createCrudRouter(ctrl.reservationGuestsCrud));

router.post('/stays/check-in/:reservationId', hotelServiceRoles, ctrl.checkInHandler);      // POST /api/hebergement/stays/check-in/:reservationId
router.post('/stays/check-out/:stayId', hotelServiceRoles, ctrl.checkOutHandler);           // POST /api/hebergement/stays/check-out/:stayId
router.use('/stays', hotelServiceRoles, createCrudRouter(ctrl.staysCrud));

router.get('/housekeeping/stats', hotelMaintenanceReadRoles, ctrl.housekeepingStatsHandler);            // GET /api/hebergement/housekeeping/stats
router.put('/housekeeping/:id/status', housekeepingRoles, ctrl.updateHousekeepingStatusHandler); // PUT /api/hebergement/housekeeping/:id/status
router.get('/housekeeping', hotelMaintenanceReadRoles, ctrl.housekeepingCrud.list);
router.get('/housekeeping/:id', hotelMaintenanceReadRoles, ctrl.housekeepingCrud.getOne);
router.use('/housekeeping', housekeepingRoles, createCrudRouter(ctrl.housekeepingCrud));
router.use('/lost-and-found', housekeepingRoles, createCrudRouter(ctrl.lostAndFoundCrud));
router.use('/minibar-consumptions', cashierRoles, createCrudRouter(ctrl.minibarConsumptionsCrud));

// Minibar stock management routes
router.post('/minibar/transfer-stock', stockRoles, ctrl.transferStockToMinibarHandler);     // POST /api/hebergement/minibar/transfer-stock
router.post('/minibar/consume', cashierRoles, ctrl.handleMinibarConsumptionHandler);          // POST /api/hebergement/minibar/consume
router.get('/minibar/alerts', stockRoles, ctrl.getMinibarWithAlertsHandler);                // GET /api/hebergement/minibar/alerts
router.get('/minibar/low-stock', stockRoles, ctrl.getLowStockMinibarHandler);               // GET /api/hebergement/minibar/low-stock
router.post('/minibar/restock', stockRoles, ctrl.restockMinibarHandler);                    // POST /api/hebergement/minibar/restock

// Rapport journalier Hôtel — situation des chambres durant la nuitée
// Les routes /whatsapp/* passent avant /:date, sinon « whatsapp » serait pris pour une date.
router.get('/daily-reports/whatsapp/status', managementRoles, ctrl.hotelReportWhatsappStatusHandler);          // GET  .../whatsapp/status?date=
router.get('/daily-reports/whatsapp/history', managementRoles, ctrl.hotelReportWhatsappHistoryHandler);        // GET  .../whatsapp/history?date=&limit=
router.get('/daily-reports/whatsapp/session', managementRoles, ctrl.hotelReportWhatsappSessionHandler);        // GET  .../whatsapp/session  (état + QR)
router.post('/daily-reports/whatsapp/session', managementRoles, ctrl.connectHotelReportWhatsappSessionHandler); // POST .../whatsapp/session  (démarrer / régénérer le QR)
router.delete('/daily-reports/whatsapp/session', adminOnly, ctrl.disconnectHotelReportWhatsappSessionHandler); // DELETE .../whatsapp/session?logout=true (admin)
router.get('/daily-reports/whatsapp/groups', managementRoles, ctrl.hotelReportWhatsappGroupsHandler);          // GET  .../whatsapp/groups
router.post('/daily-reports/whatsapp/recipients', managementRoles, ctrl.addHotelReportWhatsappRecipientHandler);
router.put('/daily-reports/whatsapp/recipients/:id', managementRoles, ctrl.updateHotelReportWhatsappRecipientHandler);
router.delete('/daily-reports/whatsapp/recipients/:id', managementRoles, ctrl.deleteHotelReportWhatsappRecipientHandler);

router.get('/daily-reports', hotelServiceRoles, ctrl.listHotelDailyReportsHandler);                 // GET /api/hebergement/daily-reports?start_date=&end_date=&limit=
router.get('/daily-reports/:date', hotelServiceRoles, ctrl.getHotelDailyReportHandler);             // GET /api/hebergement/daily-reports/2026-09-27
router.post('/daily-reports', hotelServiceRoles, ctrl.saveHotelDailyReportHandler);                 // POST /api/hebergement/daily-reports
router.delete('/daily-reports/:date', adminOnly, ctrl.deleteHotelDailyReportHandler);       // DELETE /api/hebergement/daily-reports/2026-09-27 (admin)

// Accommodation stock management routes
router.get('/stock', ctrl.getHebergementStockHandler);                           // GET /api/hebergement/stock
router.post('/stock', stockRoles, ctrl.addHebergementStockHandler);                          // POST /api/hebergement/stock
router.put('/stock/:id', stockRoles, ctrl.updateHebergementStockHandler);                    // PUT /api/hebergement/stock/:id
router.delete('/stock/:id', stockRoles, ctrl.deleteHebergementStockHandler);                 // DELETE /api/hebergement/stock/:id

// Hotel product history route
router.get('/product-history', stockRoles, ctrl.getHotelProductHistoryHandler);               // GET /api/hebergement/product-history?dateFrom=&dateTo=&productName=&locationId=

module.exports = router;
