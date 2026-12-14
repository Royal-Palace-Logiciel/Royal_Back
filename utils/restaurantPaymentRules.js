const PAYMENT_METHODS = new Set([
  'ESPECES', 'CREDIT', 'TPE', 'CHEQUE', 'ORANGE_MONEY', 'MVOLA', 'GRATUIT',
]);

const toCents = (value) => Math.round((Number(value) + Number.EPSILON) * 100);

function validateRestaurantPayment({ orderTotal, methods }) {
  const totalCents = toCents(orderTotal);
  if (!Number.isFinite(Number(orderTotal)) || totalCents <= 0) {
    throw new Error('Le montant de la commande est invalide.');
  }
  if (!Array.isArray(methods) || methods.length === 0) {
    throw new Error('Sélectionnez au moins un mode de paiement.');
  }

  const seenMethods = new Set();
  const normalizedMethods = methods.map((item) => {
    const method = String(item?.moyen_paiement || '').trim().toUpperCase();
    const amount = Number(item?.montant);
    const amountCents = toCents(amount);
    if (!PAYMENT_METHODS.has(method)) {
      throw new Error('Un mode de paiement est invalide.');
    }
    if (seenMethods.has(method)) {
      throw new Error('Un mode de paiement ne peut être sélectionné qu’une seule fois.');
    }
    seenMethods.add(method);
    if (!Number.isFinite(amount) || amountCents <= 0) {
      throw new Error(`Le montant du mode ${method} doit être positif.`);
    }
    return { moyen_paiement: method, montant: amountCents / 100, cents: amountCents };
  });

  const allocatedCents = normalizedMethods.reduce((sum, method) => sum + method.cents, 0);
  if (allocatedCents !== totalCents) {
    throw new Error('La somme des modes de paiement doit être exactement égale au montant de la commande.');
  }

  return {
    amount: totalCents / 100,
    methods: normalizedMethods.map(({ moyen_paiement, montant }) => ({ moyen_paiement, montant })),
  };
}

module.exports = { PAYMENT_METHODS, validateRestaurantPayment };
