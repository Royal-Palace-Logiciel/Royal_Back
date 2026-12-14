const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBarPayment } = require('../utils/barPaymentRules');

test('validates a full Bar order split across two payment methods', () => {
  const payment = validateBarPayment({
    orderTotal: 125000,
    methods: [
      { moyen_paiement: 'ESPECES', montant: 50000 },
      { moyen_paiement: 'MVOLA', montant: 75000 },
    ],
  });

  assert.equal(payment.amount, 125000);
  assert.deepEqual(payment.methods, [
    { moyen_paiement: 'ESPECES', montant: 50000 },
    { moyen_paiement: 'MVOLA', montant: 75000 },
  ]);
});

test('rejects a split that does not equal the order total', () => {
  assert.throws(() => validateBarPayment({
    orderTotal: 125000,
    methods: [{ moyen_paiement: 'ESPECES', montant: 124999 }],
  }), /exactement égale/i);
});

test('rejects invalid, non-positive, and repeated payment methods', () => {
  assert.throws(() => validateBarPayment({
    orderTotal: 100,
    methods: [{ moyen_paiement: 'UNKNOWN', montant: 100 }],
  }), /mode de paiement est invalide/i);
  assert.throws(() => validateBarPayment({
    orderTotal: 100,
    methods: [{ moyen_paiement: 'ESPECES', montant: 0 }],
  }), /doit être positif/i);
  assert.throws(() => validateBarPayment({
    orderTotal: 100,
    methods: [
      { moyen_paiement: 'TPE', montant: 50 },
      { moyen_paiement: 'TPE', montant: 50 },
    ],
  }), /ne peut être sélectionné qu’une seule fois/i);
});
