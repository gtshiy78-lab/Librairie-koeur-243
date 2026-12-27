import { normalizeName, type SenderVerificationStatus } from './smsParser';
import type { ConfirmationStatus, MirroredOrder } from './store';

export interface ReconciliationInput {
  transactionRef: string;
  currency: 'CDF' | 'USD';
  amountReceived: number;
  payerName: string;
  payerPhone: string | null;
  receivedAtMs: number;
  rawSms: string;
  isMalformed: boolean;
  parseIssues: string[];
  senderVerified: SenderVerificationStatus;
  isDuplicate: boolean;
}

export interface ReconciliationDecision {
  status: ConfirmationStatus;
  matchedOrderId: string | null;
  candidateOrderIds: string[];
  reason: string;
  paymentValidated: boolean;
  surplusAmount: number;
  crossCurrency: boolean;
}

function namesMatchExactly(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  return na.length >= 2 && nb.length >= 2 && na === nb;
}

function namesLookSimilar(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (na.length < 3 || nb.length < 3) return false;
  if (na === nb) return true;
  const tokensA = new Set(na.split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(nb.split(' ').filter((t) => t.length >= 2));
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return overlap >= 1 && overlap >= Math.min(tokensA.size, tokensB.size) - 0;
}

/**
 * Deterministic reconciliation engine for Librairie Kœur Mobile Money confirmations.
 *
 * Security invariants:
 * - Never auto-confirms duplicate refs, malformed SMS, or invalid/zero/negative amounts.
 * - Never auto-confirms expired unpaid orders (> 20-minute window).
 * - Never invents exchange rates or converts cross-currency payments; ALWAYS routes cross-currency to manual_review.
 * - Never auto-confirms when 2+ competing pending orders match (ambiguous -> manual_review).
 * - Never auto-confirms when SMS sender is missing or unverified (requires manual review).
 * - Classifies unrelated / personal transfers as 'unexpected' so they are excluded from sales totals.
 */
export function reconcileConfirmation(
  input: ReconciliationInput,
  orders: MirroredOrder[],
): ReconciliationDecision {
  if (input.isDuplicate) {
    return {
      status: 'duplicate',
      matchedOrderId: null,
      candidateOrderIds: [],
      reason: `Doublon détecté : la référence ${input.transactionRef} a déjà été enregistrée.`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  if (!Number.isFinite(input.amountReceived) || input.amountReceived <= 0) {
    return {
      status: 'rejected',
      matchedOrderId: null,
      candidateOrderIds: [],
      reason: 'Montant reçu invalide (nul, négatif ou non numérique).',
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  if (input.isMalformed) {
    return {
      status: 'rejected',
      matchedOrderId: null,
      candidateOrderIds: [],
      reason: `SMS mal formé : ${input.parseIssues.join(' ')}`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  const normalizedPayerName = normalizeName(input.payerName || '');
  const pendingOrders = orders.filter((o) => o.status === 'pending_payment');
  const expiredOrders = orders.filter((o) => o.status === 'expired');

  // Step 1: Check same-currency pending orders by identity (phone for CDF, exact name for USD, or both)
  const sameCurrencyCandidates = pendingOrders.filter((o) => {
    if (o.currency !== input.currency) return false;
    if (input.currency === 'CDF') {
      return Boolean(input.payerPhone && o.payerPhone === input.payerPhone);
    }
    // USD: match by exact normalized payer name (phone optional on Airtel USD SMS)
    const nameOk = Boolean(normalizedPayerName && o.payerName && namesMatchExactly(normalizedPayerName, o.payerName));
    const phoneOk = Boolean(input.payerPhone && o.payerPhone === input.payerPhone);
    return nameOk || phoneOk;
  });

  // Step 2: Check cross-currency pending orders (Situation A: req USD/rec CDF, Situation B: req CDF/rec USD)
  const crossCurrencyCandidates = pendingOrders.filter((o) => {
    if (o.currency === input.currency) return false;
    const phoneMatch = Boolean(input.payerPhone && o.payerPhone === input.payerPhone);
    const exactNameMatch = Boolean(
      normalizedPayerName &&
        ((o.payerName && namesMatchExactly(normalizedPayerName, o.payerName)) ||
          namesMatchExactly(normalizedPayerName, o.userName)),
    );
    const similarNameMatch = Boolean(
      normalizedPayerName &&
        ((o.payerName && namesLookSimilar(normalizedPayerName, o.payerName)) ||
          namesLookSimilar(normalizedPayerName, o.userName)),
    );
    return phoneMatch || exactNameMatch || similarNameMatch;
  });

  // Handle cross-currency without automatic conversion or invented rates
  if (sameCurrencyCandidates.length === 0 && crossCurrencyCandidates.length > 0) {
    const first = crossCurrencyCandidates[0];
    const situationLabel =
      first.currency === 'USD' && input.currency === 'CDF'
        ? 'Situation A : commande en USD, paiement reçu en CDF'
        : 'Situation B : commande en CDF, paiement reçu en USD';
    return {
      status: 'manual_review',
      matchedOrderId: null,
      candidateOrderIds: crossCurrencyCandidates.map((o) => o.id),
      reason: `${situationLabel}. Aucune conversion automatique ni taux inventé — vérification manuelle requise du nom et du montant.`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: true,
    };
  }

  // Step 3: Check late payments against expired orders (NEVER auto-validate)
  if (sameCurrencyCandidates.length === 0) {
    const expiredMatches = expiredOrders.filter((o) => {
      const phoneMatch = Boolean(input.payerPhone && o.payerPhone === input.payerPhone);
      const nameMatch = Boolean(
        normalizedPayerName &&
          ((o.payerName && namesMatchExactly(normalizedPayerName, o.payerName)) ||
            namesMatchExactly(normalizedPayerName, o.userName)),
      );
      return phoneMatch || nameMatch;
    });

    if (expiredMatches.length > 0) {
      return {
        status: 'manual_review',
        matchedOrderId: null,
        candidateOrderIds: expiredMatches.map((o) => o.id),
        reason: 'Paiement tardif reçu pour une commande expirée (> 20 minutes). Validation automatique interdite.',
        paymentValidated: false,
        surplusAmount: 0,
        crossCurrency: false,
      };
    }

    // Step 4: Check similarity-only pending matches (avoid silent auto-confirm)
    const similarityCandidates = pendingOrders.filter((o) => {
      if (!normalizedPayerName) return false;
      return (
        (o.payerName && namesLookSimilar(normalizedPayerName, o.payerName)) ||
        namesLookSimilar(normalizedPayerName, o.userName)
      );
    });
    if (similarityCandidates.length > 0) {
      return {
        status: 'manual_review',
        matchedOrderId: null,
        candidateOrderIds: similarityCandidates.map((o) => o.id),
        reason: 'Correspondance partielle du nom uniquement. Contrôle manuel obligatoire.',
        paymentValidated: false,
        surplusAmount: 0,
        crossCurrency: similarityCandidates.some((o) => o.currency !== input.currency),
      };
    }

    // Step 5: No matching order at all -> classify personal / unrelated transfers as 'unexpected'
    const looksLikePersonalTransfer =
      /\b(famille|maman|papa|frere|frère|soeur|sœur|loyer|transport|cadeau|personnel|tontine|depôt|depot|envoi)\b/i.test(
        input.rawSms,
      ) || orders.length > 0;

    return {
      status: looksLikePersonalTransfer ? 'unexpected' : 'unmatched',
      matchedOrderId: null,
      candidateOrderIds: [],
      reason: looksLikePersonalTransfer
        ? 'Transfert inattendu / personnel sans commande correspondante. Exclu du chiffre d’affaires et des ventes.'
        : 'Aucune commande active correspondante trouvée (à vérifier par l’administration).',
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  // Step 6: Multiple competing same-currency orders -> ambiguous
  if (sameCurrencyCandidates.length > 1) {
    return {
      status: 'manual_review',
      matchedOrderId: null,
      candidateOrderIds: sameCurrencyCandidates.map((o) => o.id),
      reason: `Ambiguïté : ${sameCurrencyCandidates.length} commandes en attente correspondent au payeur. Attribution manuelle obligatoire.`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  // Single candidate found
  const candidate = sameCurrencyCandidates[0];

  // Check 20-minute validity window strictly against receivedAtMs
  if (input.receivedAtMs > candidate.expiresAtMs) {
    return {
      status: 'manual_review',
      matchedOrderId: null,
      candidateOrderIds: [candidate.id],
      reason: `Commande ${candidate.id} expirée lors de la réception du paiement (fenêtre de 20 min dépassée). Validation automatique bloquée.`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  // Check underpayment
  if (input.amountReceived < candidate.amountDue) {
    return {
      status: 'manual_review',
      matchedOrderId: null,
      candidateOrderIds: [candidate.id],
      reason: `Montant insuffisant : reçu ${input.amountReceived} ${input.currency} pour ${candidate.amountDue} ${candidate.currency} dus.`,
      paymentValidated: false,
      surplusAmount: 0,
      crossCurrency: false,
    };
  }

  // USD requires exact name verification when name is present on order
  if (input.currency === 'USD' && candidate.payerName) {
    if (!normalizedPayerName || !namesMatchExactly(normalizedPayerName, candidate.payerName)) {
      return {
        status: 'manual_review',
        matchedOrderId: null,
        candidateOrderIds: [candidate.id],
        reason: 'Paiement USD : le nom du payeur est absent ou ne correspond pas exactement au nom déclaré sur la commande.',
        paymentValidated: false,
        surplusAmount: 0,
        crossCurrency: false,
      };
    }
  }

  // Sender verification gate: never auto-validate if senderNumber is missing or untrusted
  if (input.senderVerified !== 'verified') {
    return {
      status: 'manual_review',
      matchedOrderId: null,
      candidateOrderIds: [candidate.id],
      reason:
        input.senderVerified === 'missing_sender'
          ? 'Émetteur SMS (senderNumber) non transmis par MacroDroid. Vérification manuelle requise avant validation.'
          : 'Émetteur SMS non reconnu dans la liste des numéros de confiance. Vérification manuelle obligatoire.',
      paymentValidated: false,
      surplusAmount: Math.max(0, Number((input.amountReceived - candidate.amountDue).toFixed(2))),
      crossCurrency: false,
    };
  }

  const surplusAmount = Math.max(0, Number((input.amountReceived - candidate.amountDue).toFixed(2)));

  return {
    status: 'matched',
    matchedOrderId: candidate.id,
    candidateOrderIds: [candidate.id],
    reason:
      surplusAmount > 0
        ? `Rapprochement validé avec surplus de ${surplusAmount} ${input.currency} (commande ${candidate.id}).`
        : `Rapprochement exact validé dans le délai de 20 minutes (commande ${candidate.id}).`,
    paymentValidated: true,
    surplusAmount,
    crossCurrency: false,
  };
}
