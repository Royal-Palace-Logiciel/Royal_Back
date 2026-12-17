const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReservationDecoration } = require('../controllers/hebergementController');

test('normalise les types de décoration autorisés', () => {
  for (const decoration of ['NUIT_DE_NOCES', 'ANNIVERSAIRE_MARIAGE', 'SAINT_VALENTIN', 'ANNIVERSAIRE']) {
    assert.equal(normalizeReservationDecoration(decoration.toLowerCase()), decoration);
  }
  assert.equal(normalizeReservationDecoration(' ANNIVERSAIRE_MARIAGE '), 'ANNIVERSAIRE_MARIAGE');
});

test('accepte une décoration absente ou vide', () => {
  assert.equal(normalizeReservationDecoration(null), null);
  assert.equal(normalizeReservationDecoration(''), null);
});

test('refuse un type de décoration inconnu', () => {
  assert.throws(
    () => normalizeReservationDecoration('DEMANDE_PERSONNALISEE'),
    (error) => error.status === 400
  );
});
