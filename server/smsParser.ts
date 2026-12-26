export interface ParsedSmsPayment {
  currency: 'USD' | 'CDF' | null;
  amountReceived: number | null;
  payerName: string;
  payerPhone: string | null;
  transactionRef: string | null;
  formatDetected: 'CI' | 'PP' | 'generic' | 'unknown';
}

export function normalizeName(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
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

/**
 * Parses Airtel / Mobile Money DRC SMS payloads supporting both CI and PP formats.
 * Handles USD (amount + payer name, optional phone) and CDF (phone+name OR name+phone).
 */
export function parseMobileMoneySms(rawSms: string): ParsedSmsPayment {
  const cleaned = rawSms.replace(/\s+/g, ' ').trim();
  const formatDetected: ParsedSmsPayment['formatDetected'] = /\bCI[0-9A-Za-z._-]+\b/i.test(cleaned)
    ? 'CI'
    : /\bPP[0-9A-Za-z._-]+\b/i.test(cleaned)
      ? 'PP'
      : cleaned.length > 0
        ? 'generic'
        : 'unknown';

  // Transaction ref (CI..., PP..., Ref..., ID...)
  const refMatch =
    cleaned.match(/\b((?:CI|PP)[0-9A-Za-z.\-_]{4,40})\b/i) ||
    cleaned.match(/(?:Ref|ID|Transaction|Trans\.?\s*ID)\s*[:#]?\s*([0-9A-Za-z.\-_]{4,40})/i);
  const transactionRef = refMatch ? refMatch[1].replace(/[^a-zA-Z0-9_-]/g, '_') : null;

  // Currency & amount
  let currency: 'USD' | 'CDF' | null = null;
  let amountReceived: number | null = null;
  const amountAfter = cleaned.match(/(\d+(?:[., ]\d{1,3})*)\s*(USD|CDF|FC|\$)/i);
  const amountBefore = cleaned.match(/(USD|CDF|FC|\$)\s*(\d+(?:[., ]\d{1,3})*)/i);

  if (amountAfter) {
    currency = /USD|\$/i.test(amountAfter[2]) ? 'USD' : 'CDF';
    amountReceived = parseNumber(amountAfter[1]);
  } else if (amountBefore) {
    currency = /USD|\$/i.test(amountBefore[1]) ? 'USD' : 'CDF';
    amountReceived = parseNumber(amountBefore[2]);
  }

  // Phone number (optional — USD SMS often omit payer phone)
  const phoneMatch = cleaned.match(/\b((?:\+?243|0)[89]\d{8})\b/);
  const payerPhone = phoneMatch ? normalizeDrcPhone(phoneMatch[1]) : null;

  // Payer name extraction (supports "de NOM", "from NOM", phone-then-name, name-then-phone)
  let payerName = '';
  const fromMatch = cleaned.match(
    /(?:\bde\b|\bfrom\b|\brecu de\b|\breçu de\b)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9' -]{2,80}?)(?:\s+(?:Ref|ID|Transaction|le|à|on|au|0[89]\d{8}|243\d{9}|solde|balance|\.|$))/i,
  );
  if (fromMatch) {
    payerName = fromMatch[1].replace(/\b0[89]\d{8}\b/g, '').trim();
  }
  if (!payerName && payerPhone) {
    // Try name right before or right after phone number (CDF flexible order)
    const afterPhone = cleaned.match(
      new RegExp(`${payerPhone.slice(1)}[\\s,-]+([A-Za-zÀ-ÖØ-öø-ÿ' ]{2,60}?)(?:\\.|,|Ref|ID|solde|$)`, 'i'),
    );
    const beforePhone = cleaned.match(
      new RegExp(`([A-Za-zÀ-ÖØ-öø-ÿ' ]{2,60}?)[\\s,-]+(?:0|243)?${payerPhone.slice(1)}`, 'i'),
    );
    payerName = (afterPhone?.[1] || beforePhone?.[1] || '').trim();
  }

  return {
    currency,
    amountReceived,
    payerName,
    payerPhone,
    transactionRef,
    formatDetected,
  };
}

function parseNumber(raw: string): number | null {
  const normalized = raw.replace(/\s/g, '').replace(',', '.');
  const val = Number(normalized);
  return Number.isFinite(val) && val > 0 ? val : null;
}
