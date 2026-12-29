export interface ParsedSmsPayment {
  currency: 'USD' | 'CDF' | null;
  amountReceived: number | null;
  payerName: string;
  payerPhone: string | null;
  transactionRef: string | null;
  formatDetected: 'CI' | 'PP' | 'generic' | 'unknown';
  isMalformed: boolean;
  parseIssues: string[];
}

export type SenderVerificationStatus = 'verified' | 'unverified_sender' | 'missing_sender';

export function normalizeName(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function normalizeDrcPhone(input: string): string | null {
  const digits = input.replace(/\D+/g, '');
  if (/^0\d{9}$/.test(digits)) return digits;
  if (/^243\d{9}$/.test(digits)) return `0${digits.slice(3)}`;
  return null;
}

export function normalizeSenderNumber(input?: string | null): string | null {
  if (!input) return null;
  const cleaned = input.replace(/[^A-Za-z0-9+]/g, '').trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

export function verifySmsSender(
  senderNumber: string | null | undefined,
  trustedSenders: string[],
): { status: SenderVerificationStatus; normalizedSender: string | null } {
  const normalizedSender = normalizeSenderNumber(senderNumber);
  if (!normalizedSender) {
    return { status: 'missing_sender', normalizedSender: null };
  }
  const normalizedTrusted = trustedSenders
    .map((s) => normalizeSenderNumber(s))
    .filter((s): s is string => Boolean(s));

  if (normalizedTrusted.includes(normalizedSender)) {
    return { status: 'verified', normalizedSender };
  }
  return { status: 'unverified_sender', normalizedSender };
}

export function parsePositiveNumber(raw: string): number | null {
  const compact = String(raw ?? '').replace(/[\s\u00A0\u202F]/g, '');
  if (!compact) return null;

  // Handle thousand separators like "25,000" or "25.000" vs decimal "12,50" or "12.50"
  let normalized = compact;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(compact)) {
    normalized = compact.replace(/,/g, '');
  } else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(compact)) {
    normalized = compact.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(,\d{3})+,\d{1,2}$/.test(compact)) {
    const lastComma = compact.lastIndexOf(',');
    normalized = compact.slice(0, lastComma).replace(/,/g, '') + '.' + compact.slice(lastComma + 1);
  } else {
    normalized = compact.replace(',', '.');
  }

  const val = Number(normalized);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export function normalizeTransactionRef(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
}

/**
 * Parses Airtel Money / Mobile Money DRC SMS payloads supporting both CI and PP formats.
 * Handles CDF (phone+name OR name+phone) and USD (amount + payer name, optional phone).
 */
export function parseMobileMoneySms(rawSms: string): ParsedSmsPayment {
  const parseIssues: string[] = [];
  const cleaned = rawSms.replace(/\s+/g, ' ').trim();

  if (cleaned.length < 10) {
    return {
      currency: null,
      amountReceived: null,
      payerName: '',
      payerPhone: null,
      transactionRef: null,
      formatDetected: 'unknown',
      isMalformed: true,
      parseIssues: ['SMS trop court ou vide.'],
    };
  }

  const formatDetected: ParsedSmsPayment['formatDetected'] = /\bCI[0-9A-Za-z._-]+\b/i.test(cleaned)
    ? 'CI'
    : /\bPP[0-9A-Za-z._-]+\b/i.test(cleaned)
      ? 'PP'
      : cleaned.length > 0
        ? 'generic'
        : 'unknown';

  // Transaction ref (CI..., PP..., Ref..., ID..., Trans.ID..., TID..., Txn ID...)
  const refMatch =
    cleaned.match(/\b((?:CI|PP)[0-9A-Za-z.\-_]{4,40})(?![0-9A-Za-z])/i) ||
    cleaned.match(/(?:Ref|ID|Transaction|Trans\.?\s*ID|Txn\.?\s*ID|TID)\s*[:#]?\s*([0-9A-Za-z.\-_]{4,40})/i);
  const rawRefCandidate = refMatch ? refMatch[1].replace(/[.,;:!?]+$/g, '') : '';
  const transactionRef = rawRefCandidate ? normalizeTransactionRef(rawRefCandidate) : null;
  if (!transactionRef) {
    parseIssues.push('Référence de transaction introuvable dans le SMS.');
  }

  // Reject explicit negative amounts
  if (/(?:^|\s)-\s*\d+(?:[.,]\d+)?\s*(?:USD|CDF|FC|\$)/i.test(cleaned)) {
    parseIssues.push('Montant négatif détecté dans le SMS.');
  }

  // Currency & amount (CDF / FC / USD / $), including space-separated thousands with decimals (e.g. "1 000,50 CDF")
  let currency: 'USD' | 'CDF' | null = null;
  let amountReceived: number | null = null;
  const amountAfter = cleaned.match(
    /(?<![A-Za-z0-9-])(\d{1,3}(?:[.,\s\u00A0\u202F]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(CDF|FC|USD|\$)\b/i,
  );
  const amountBefore = cleaned.match(
    /\b(CDF|FC|USD|\$)\s*(\d{1,3}(?:[.,\s\u00A0\u202F]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?![A-Za-z0-9])/i,
  );

  if (amountAfter) {
    currency = /USD|\$/i.test(amountAfter[2]) ? 'USD' : 'CDF';
    amountReceived = parsePositiveNumber(amountAfter[1]);
  } else if (amountBefore) {
    currency = /USD|\$/i.test(amountBefore[1]) ? 'USD' : 'CDF';
    amountReceived = parsePositiveNumber(amountBefore[2]);
  } else if (/\b\d+(?:[.,]\d+)?\s*(?:EUR|GBP|XOF|XAF)\b/i.test(cleaned)) {
    parseIssues.push('Devise non prise en charge dans le SMS (seuls CDF et USD sont acceptés).');
  }

  if (!currency) {
    parseIssues.push('Devise CDF/USD non reconnue dans le SMS.');
  }
  if (!amountReceived || amountReceived <= 0) {
    parseIssues.push('Montant positif valide introuvable dans le SMS.');
  }

  // Phone number (optional — USD SMS often omit payer phone). Handles "+243..." properly without failing \b before "+".
  const phoneMatch = cleaned.match(/(?:^|[^\dA-Za-z])((?:\+?243|0)[89]\d{8})\b/);
  const payerPhone = phoneMatch ? normalizeDrcPhone(phoneMatch[1]) : null;

  // Payer name extraction (supports "de NOM", "from NOM", "par NOM", phone-then-name, name-then-phone)
  let payerName = '';
  const fromMatch = cleaned.match(
    /(?:\brecu de\b|\breçu de\b|\bde\b|\bfrom\b|\bpar\b)\s+([A-Za-zÀ-ÖØ-öø-ÿ' -]{2,80}?)(?=\s*(?:\.|,|;|:|\bRef\b|\bID\b|\bTID\b|\bTransaction\b|\bTrans\.?\b|\bTxn\.?\b|\ble\b|\bà\b|\bon\b|\bau\b|\bNouveau\b|\bsolde\b|\bbalance\b|\b0[89]\d{8}\b|\+?243\d{9}\b|$))/i,
  );
  if (fromMatch) {
    payerName = fromMatch[1]
      .replace(/\+?243[89]\d{8}\b|\b0[89]\d{8}\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!payerName && payerPhone) {
    const phoneCore = payerPhone.slice(1);
    const afterPhone = cleaned.match(
      new RegExp(`${phoneCore}[\\s,:-]+([A-Za-zÀ-ÖØ-öø-ÿ' ]{2,60}?)(?=\\s*(?:\\.|,|;|\\bRef\\b|\\bID\\b|\\bTID\\b|\\bTransaction\\b|\\bTrans\\.?\\b|\\ble\\b|\\bau\\b|\\bon\\b|\\bsolde\\b|\\bNouveau\\b|$))`, 'i'),
    );
    const beforePhone = cleaned.match(
      new RegExp(`([A-Za-zÀ-ÖØ-öø-ÿ' ]{2,60}?)[\\s,:-]+(?:\\+?243|0)${phoneCore}`, 'i'),
    );
    const candidate = (afterPhone?.[1] || beforePhone?.[1] || '').trim();
    if (!/\b(recu|reçu|argent|solde|cdf|usd|fc)\b/i.test(candidate)) {
      payerName = candidate;
    }
  }

  const normalizedPayerName = payerName ? normalizeName(payerName) : '';
  const isMalformed = !transactionRef || !currency || !amountReceived || parseIssues.some((p) => p.includes('négatif') || p.includes('non prise en charge'));

  return {
    currency,
    amountReceived,
    payerName: normalizedPayerName,
    payerPhone,
    transactionRef,
    formatDetected,
    isMalformed,
    parseIssues,
  };
}
