// routes/restaurantRoutes.js
const express = require('express');
const ctrl = require('../controllers/restaurantController');
const { createCrudRouter } = require('./routeFactory');
const stockCtrl = require('../controllers/stockController');
const { requireAuth, requireRole } = require('../middlewares/auth');

const router = express.Router();
const serviceRoles = requireRole('admin', 'manager', 'caisse', 'caissier', 'receptioniste');
const cashierRoles = requireRole('admin', 'manager', 'caisse', 'caissier');
const managementRoles = requireRole('admin', 'manager', 'stock_manager');

// Les opérations de salle, caisse et stock sont toutes réservées à une session
// authentifiée. Les restrictions de rôle plus fines ci-dessous restent actives.
router.use(requireAuth);
router.get('/reports/hotel-breakfast', requireAuth, ctrl.getHotelBreakfastReportHandler);
router.get('/conference/bookings', requireAuth, ctrl.listConferenceBookingsHandler);
router.post('/conference/bookings', serviceRoles, ctrl.createConferenceBookingHandler);
router.get('/reports/:date', requireAuth, ctrl.getRestaurantReportHandler);
router.post('/reports', cashierRoles, ctrl.saveRestaurantReportHandler);
router.delete('/orders/:id', requireAuth, requireRole('admin'), ctrl.ordersCrud.remove);
router.get('/product-history', requireAuth, requireRole('admin'), ctrl.getProductHistoryHandler);
// Stock restaurant - same data as stock module, with labels needed for the interface.
router.get('/stock', ctrl.restaurantStockHandler);
router.get('/stock/movements', ctrl.restaurantStockMovementsHandler);
router.post('/stock/adjust', managementRoles, ctrl.adjustRestaurantStockHandler);
router.get('/stock/locations', ctrl.restaurantStockLocationsHandler);
// DELETE /api/restaurant/stock?id=... or ?product_id=...&location_id=...
router.delete('/stock', managementRoles, ctrl.removeRestaurantStockHandler);
router.use('/stock/locations', managementRoles, createCrudRouter(stockCtrl.stockLocationsCrud));
router.get('/products/order-options', ctrl.productsCrud.orderOptions);
router.get('/products/:id/options', ctrl.productsCrud.getOptions);
router.put('/products/:id/options', managementRoles, ctrl.productsCrud.saveOptions);
router.get('/products/:id/recipe', ctrl.productsCrud.getRecipe);
router.put('/products/:id/recipe', managementRoles, ctrl.productsCrud.saveRecipe);
router.get('/products/next-code', ctrl.productsCrud.nextCode);
router.use('/products', managementRoles, createCrudRouter(ctrl.productsCrud));
router.use('/units', managementRoles, createCrudRouter(stockCtrl.unitsCrud));
router.use('/product-types', managementRoles, createCrudRouter(stockCtrl.productTypesCrud));
router.use('/categories', managementRoles, createCrudRouter(stockCtrl.categoriesCrud));
router.use('/subcategories', managementRoles, createCrudRouter(stockCtrl.subcategoriesCrud));
router.use('/suppliers', managementRoles, createCrudRouter(stockCtrl.suppliersCrud));
router.get('/purchases', ctrl.listRestaurantPurchasesHandler);
router.post('/purchases', managementRoles, ctrl.createRestaurantPurchaseHandler);
router.get('/purchases/:id', ctrl.restaurantPurchaseDetailHandler);

// Tables
router.get('/tables', ctrl.tablesCrud.list);
router.get('/tables/:id', ctrl.tablesCrud.getOne);
router.post('/tables', serviceRoles, ctrl.tablesCrud.create);
router.put('/tables/:id', serviceRoles, ctrl.tablesCrud.update);
router.delete('/tables/:id', managementRoles, ctrl.tablesCrud.remove);

// Menu
router.get('/menu', ctrl.menuHandler);

// Orders - specific routes BEFORE CRUD
router.post('/orders', serviceRoles, ctrl.createOrderHandler);
router.post('/orders/close-all', cashierRoles, ctrl.closeAllRestaurantOrdersHandler);
router.get('/orders/in-progress', ctrl.ordersInProgressHandler);
router.get('/orders/history-total', ctrl.historyTotalHandler);
router.get('/orders/sales-quantities', cashierRoles, ctrl.restaurantSalesQuantitiesHandler);
router.get('/orders/:id/invoice', ctrl.orderInvoiceHandler);
router.get('/orders/:id/invoice.pdf', ctrl.orderInvoicePdfHandler);
router.get('/orders/:id/detail', ctrl.orderDetailHandler);
router.put('/orders/:id', serviceRoles, ctrl.updateOrderHandler);
router.put('/orders/:id/status', serviceRoles, ctrl.updateOrderStatusHandler);
router.get('/orders', ctrl.ordersCrud.list);
router.get('/orders/:id', ctrl.ordersCrud.getOne);
router.use('/order-items', serviceRoles, createCrudRouter(ctrl.orderItemsCrud));

// Recipes routes removed

// Cashiers & Sessions
router.post('/cashier/open', cashierRoles, ctrl.openCashierHandler);
router.post('/cashier/close', cashierRoles, ctrl.closeCashierHandler);
router.get('/cashier/status', ctrl.cashierStatusHandler);
router.use('/cashiers', managementRoles, createCrudRouter(ctrl.cashiersCrud));
router.use('/sessions', cashierRoles, createCrudRouter(ctrl.sessionsCrud));

// Payments
router.post('/payments', cashierRoles, ctrl.processPaymentHandler);
router.post('/bill-to-room', serviceRoles, ctrl.billToRoomHandler);

// Stats
router.get('/stats', ctrl.statsHandler);

module.exports = router;
