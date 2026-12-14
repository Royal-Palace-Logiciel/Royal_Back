const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRestaurantPayment } = require('../utils/restaurantPaymentRules');
const { getRestaurantOrderTotal } = require('../models/restaurantModel');

test('derives an order total from its items when the stored total is zero', () => {
  const items = [
    { quantite: '2', prix_unitaire: '3000' },
    { quantite: '1', prix_unitaire: '2000' },
  ];

  assert.equal(getRestaurantOrderTotal({ montant_total: 0 }, items), 8000);
  assert.equal(getRestaurantOrderTotal({ montant_total: '7500' }, items), 7500);
});

test('validates a full restaurant order split across two payment methods', () => {
  const payment = validateRestaurantPayment({
    orderTotal: 125000,
    methods: [
      { moyen_paiement: 'ESPECES', montant: 50000 },
      { moyen_paiement: 'ORANGE_MONEY', montant: 75000 },
    ],
  });

  assert.equal(payment.amount, 125000);
  assert.deepEqual(payment.methods, [
    { moyen_paiement: 'ESPECES', montant: 50000 },
    { moyen_paiement: 'ORANGE_MONEY', montant: 75000 },
  ]);
});

test('rejects a payment allocation that does not cover the full order total', () => {
  assert.throws(() => validateRestaurantPayment({
    orderTotal: 125000,
    methods: [{ moyen_paiement: 'ESPECES', montant: 124999 }],
  }), /exactement égale/i);
});

test('rejects invalid, non-positive, or repeated payment methods', () => {
  const orderTotal = 100;
  assert.throws(() => validateRestaurantPayment({
    orderTotal,
    methods: [{ moyen_paiement: 'UNKNOWN', montant: orderTotal }],
  }), /mode de paiement est invalide/i);
  assert.throws(() => validateRestaurantPayment({
    orderTotal,
    methods: [{ moyen_paiement: 'ESPECES', montant: 0 }],
  }), /doit être positif/i);
  assert.throws(() => validateRestaurantPayment({
    orderTotal,
    methods: [
      { moyen_paiement: 'ESPECES', montant: 50 },
      { moyen_paiement: 'ESPECES', montant: 50 },
    ],
  }), /ne peut être sélectionné qu’une seule fois/i);
});
