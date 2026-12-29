import type { InboundConfirmationRecord, MirroredOrder } from './store';

export interface DailyReportPayerCdf {
  payerName: string;
  payerPhone: string;
  amount: number;
  transactionRef: string;
  receivedAt: string;
}

export interface DailyReportPayerUsd {
  payerName: string;
  amount: number;
  transactionRef: string;
  receivedAt: string;
}

export interface BookSalesSummary {
  title: string;
  salesCount: number;
  revenueCdf: number;
  revenueUsd: number;
}

export interface DailyReportMetrics {
  reportDate: string;
  timezone: 'Africa/Lubumbashi';
  totalCdfReceived: number;
  totalUsdReceived: number;
  transactionsCdfCount: number;
  transactionsUsdCount: number;
  paidOrdersCount: number;
  pendingOrdersCount: number;
  expiredOrdersCount: number;
  unexpectedCount: number;
  unmatchedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  manualReviewCount: number;
  totalBooksSold: number;
  creditsGrantedCdf: number;
  creditsGrantedUsd: number;
  surplusCdf: number;
  surplusUsd: number;
  refundsCompletedCdf: number;
  refundsCompletedUsd: number;
  cdfPayers: DailyReportPayerCdf[];
  usdPayers: DailyReportPayerUsd[];
  booksSold: BookSalesSummary[];
}

export interface BuiltDailyReport {
  reportDate: string;
  event: 'librairie_koeur_rapport';
  adminPhones: string[];
  smsText: string;
  smsParts: string[];
  metrics: DailyReportMetrics;
}

function formatCdf(amount: number): string {
  return `${Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FC`;
}

function formatUsd(amount: number): string {
  return `${amount.toFixed(2).replace('.', ',')} $`;
}

export function getLubumbashiDate(isoOrDate: string | Date): string {
  const dt = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lubumbashi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

export function getLubumbashiNow(): { date: string; time: string } {
  const now = new Date();
  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lubumbashi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const hourFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lubumbashi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return {
    date: dateFmt.format(now),
    time: hourFmt.format(now),
  };
}

/**
 * Parses an incoming ISO-like timestamp into epoch ms.
 * If no timezone suffix (Z or ±HH:MM) is provided (e.g. "2026-12-29T15:00:00" from MacroDroid),
 * it is interpreted in Africa/Lubumbashi (+02:00) instead of the server's UTC timezone.
 */
export function parseLubumbashiTimestamp(raw?: string | null): {
  iso: string;
  ms: number;
  assumedTimezone: boolean;
  valid: boolean;
} {
  const value = String(raw || '').trim();
  if (!value) {
    const now = new Date();
    return { iso: now.toISOString(), ms: now.getTime(), assumedTimezone: false, valid: true };
  }
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const normalizedSpace = value.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)/, '$1T$2');
  const candidate =
    !hasExplicitTz && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(normalizedSpace)
      ? `${normalizedSpace}+02:00`
      : normalizedSpace;
  const dt = new Date(candidate);
  if (Number.isNaN(dt.getTime())) {
    const now = new Date();
    return { iso: now.toISOString(), ms: now.getTime(), assumedTimezone: false, valid: false };
  }
  return {
    iso: dt.toISOString(),
    ms: dt.getTime(),
    assumedTimezone: !hasExplicitTz && candidate.endsWith('+02:00'),
    valid: true,
  };
}

/**
 * Normalizes text to safe ASCII/GSM-7 characters so SMS segment counts stay predictable
 * (avoids emojis, smart quotes, decorative dashes, or ligatures that trigger UCS-2).
 */
export function sanitizeSmsAsciiText(input: string): string {
  return String(input || '')
    .replace(/Œ/g, 'OE')
    .replace(/œ/g, 'oe')
    .replace(/Æ/g, 'AE')
    .replace(/æ/g, 'ae')
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00A0|\u202F/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // Keep printable ASCII + newline only (drops emojis and unsupported symbols)
    .replace(/[^\x20-\x7E\n]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Formats a Congolese phone number strictly as a 10-digit string preserving its leading 0.
 * Never converts to number.
 */
export function normalizeAdminPhone(raw: string): string | null {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (/^0\d{9}$/.test(digits)) return digits;
  if (/^243\d{9}$/.test(digits)) return `0${digits.slice(3)}`;
  return null;
}

/**
 * Splits a single overly long line into chunks <= limit without splitting words when avoidable.
 */
function splitLongLineAtWordBoundary(line: string, limit: number): string[] {
  const result: string[] = [];
  let remaining = line.trim();
  while (remaining.length > limit) {
    let splitIdx = remaining.lastIndexOf(' ', limit);
    if (splitIdx <= 0 || splitIdx < Math.floor(limit * 0.4)) {
      // Single unbroken token (e.g. very long reference) — cut strictly at limit so nothing is lost
      const fallbackSpace = remaining.lastIndexOf(' ', limit);
      splitIdx = fallbackSpace > 0 ? fallbackSpace : limit;
    }
    const piece = remaining.slice(0, splitIdx).trimEnd();
    if (piece) result.push(piece);
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining) result.push(remaining);
  return result;
}

/**
 * Splits a report SMS into ordered parts without losing content and avoiding word splits.
 * Guarantees every returned part satisfies part.length <= maxChars AFTER pagination prefix.
 * When alwaysPaginate is true (used for Macro 2 individual SMS tasks), even a 1-part message
 * gets the "[1/1] " prefix.
 */
export function splitSmsIntoParts(
  fullText: string,
  maxChars = 480,
  options?: { alwaysPaginate?: boolean },
): string[] {
  const alwaysPaginate = Boolean(options?.alwaysPaginate);
  const normalized = sanitizeSmsAsciiText(fullText);
  if (!normalized) return [];

  const safeMax = Math.max(40, maxChars);

  if (!alwaysPaginate && normalized.length <= safeMax) {
    return [normalized];
  }

  // Iterate until prefix length (e.g. "[1/1] " = 6, "[10/12] " = 8) fits strictly within safeMax
  let prefixReserve = 6; // "[9/9] "
  for (let pass = 0; pass < 4; pass++) {
    const bodyLimit = Math.max(20, safeMax - prefixReserve);
    const lines = normalized.split('\n');
    const rawChunks: string[] = [];
    let current = '';

    for (const line of lines) {
      if (line.length > bodyLimit) {
        if (current) {
          rawChunks.push(current);
          current = '';
        }
        const pieces = splitLongLineAtWordBoundary(line, bodyLimit);
        for (const piece of pieces) {
          rawChunks.push(piece);
        }
        continue;
      }

      const candidate = current ? `${current}\n${line}` : line;
      if (candidate.length <= bodyLimit) {
        current = candidate;
      } else {
        if (current) {
          // Keep blank-line separators lossless when one lands on the exact chunk boundary
          if (line === '' && current.includes('\n')) {
            const lastNl = current.lastIndexOf('\n');
            const head = current.slice(0, lastNl);
            const carried = current.slice(lastNl + 1);
            if (head && carried.length + 1 <= bodyLimit) {
              rawChunks.push(head);
              current = `${carried}\n`;
              continue;
            }
          }
          rawChunks.push(current);
        }
        current = line;
      }
    }
    if (current) rawChunks.push(current);

    const total = rawChunks.length;
    if (total === 1 && !alwaysPaginate && rawChunks[0].length <= safeMax) {
      return [rawChunks[0]];
    }

    const worstPrefixLen = `[${total}/${total}] `.length;
    if (worstPrefixLen > prefixReserve) {
      prefixReserve = worstPrefixLen;
      continue;
    }

    const paginated = rawChunks.map((chunk, idx) => `[${idx + 1}/${total}] ${chunk}`);
    if (paginated.every((p) => p.length <= safeMax)) {
      return paginated;
    }
    prefixReserve = Math.max(prefixReserve + 1, ...paginated.map((p) => p.length - safeMax + prefixReserve));
  }

  // Final deterministic safety pass
  const fallbackLimit = Math.max(20, safeMax - 12);
  const chunks = splitLongLineAtWordBoundary(normalized.replace(/\n+/g, ' '), fallbackLimit);
  return chunks.map((chunk, idx) => `[${idx + 1}/${chunks.length}] ${chunk}`);
}

/**
 * Builds the official 18:00 Africa/Lubumbashi daily report (CDF first, USD second).
 * Unexpected / unmatched / rejected / duplicate confirmations are NEVER included in sales totals.
 */
export function buildDailyReport(params: {
  reportDate: string;
  confirmations: InboundConfirmationRecord[];
  orders: MirroredOrder[];
  adminPhones: string[];
  smsMaxChars?: number;
}): BuiltDailyReport {
  const { reportDate, confirmations, orders, adminPhones, smsMaxChars = 480 } = params;

  const dayConfirmations = confirmations.filter((c) => {
    const recDate = getLubumbashiDate(c.receivedAt || c.ingestedAt);
    return recDate === reportDate;
  });

  // Strictly validated/matched confirmations only for financial sales totals
  const validatedCdf = dayConfirmations.filter(
    (c) => c.currency === 'CDF' && c.reconciliationStatus === 'matched' && c.paymentValidated,
  );
  const validatedUsd = dayConfirmations.filter(
    (c) => c.currency === 'USD' && c.reconciliationStatus === 'matched' && c.paymentValidated,
  );

  const unexpectedList = dayConfirmations.filter((c) => c.reconciliationStatus === 'unexpected');
  const unmatchedList = dayConfirmations.filter((c) => c.reconciliationStatus === 'unmatched');
  const rejectedList = dayConfirmations.filter((c) => c.reconciliationStatus === 'rejected');
  const duplicateList = dayConfirmations.filter((c) => c.reconciliationStatus === 'duplicate');
  const manualReviewList = dayConfirmations.filter((c) => c.reconciliationStatus === 'manual_review');

  const dayOrders = orders.filter((o) => {
    if (!o.createdAtIso) return true;
    return getLubumbashiDate(o.createdAtIso) === reportDate;
  });
  const paidOrders = dayOrders.filter((o) => o.status === 'confirmed');
  const pendingOrders = dayOrders.filter((o) => o.status === 'pending_payment');
  const expiredOrders = dayOrders.filter((o) => o.status === 'expired');

  const bookMap = new Map<string, BookSalesSummary>();
  let totalBooksSold = 0;
  let creditsGrantedCdf = 0;
  let creditsGrantedUsd = 0;
  let surplusCdf = 0;
  let surplusUsd = 0;
  let refundsCompletedCdf = 0;
  let refundsCompletedUsd = 0;

  for (const order of paidOrders) {
    if (order.currency === 'CDF') {
      surplusCdf += order.surplusAmount || 0;
      if (order.surplusChoice === 'credit') creditsGrantedCdf += order.surplusAmount || 0;
      if (order.refundStatus === 'completed') refundsCompletedCdf += order.netRefundAmount || 0;
    } else {
      surplusUsd += order.surplusAmount || 0;
      if (order.surplusChoice === 'credit') creditsGrantedUsd += order.surplusAmount || 0;
      if (order.refundStatus === 'completed') refundsCompletedUsd += order.netRefundAmount || 0;
    }

    for (const item of order.items || []) {
      const existing = bookMap.get(item.title) || {
        title: item.title,
        salesCount: 0,
        revenueCdf: 0,
        revenueUsd: 0,
      };
      existing.salesCount += 1;
      if (order.currency === 'CDF') {
        existing.revenueCdf += item.unitPrice;
      } else {
        existing.revenueUsd += item.unitPrice;
      }
      bookMap.set(item.title, existing);
      totalBooksSold += 1;
    }
  }

  const totalCdfReceived = validatedCdf.reduce((sum, c) => sum + c.amountReceived, 0);
  const totalUsdReceived = validatedUsd.reduce((sum, c) => sum + c.amountReceived, 0);

  const cdfPayers: DailyReportPayerCdf[] = validatedCdf.map((c) => ({
    payerName: c.payerName || 'NON PRECISE',
    payerPhone: c.payerPhone || 'NON PRECISE',
    amount: c.amountReceived,
    transactionRef: c.transactionRef,
    receivedAt: c.receivedAt,
  }));

  const usdPayers: DailyReportPayerUsd[] = validatedUsd.map((c) => ({
    payerName: c.payerName || 'NON PRECISE',
    amount: c.amountReceived,
    transactionRef: c.transactionRef,
    receivedAt: c.receivedAt,
  }));

  const booksSold = Array.from(bookMap.values());

  const lines: string[] = [
    `LIBRAIRIE KOEUR - RAPPORT ${reportDate} 18:00 (Lubumbashi)`,
    `A. RESUME FINANCIER`,
    `- Total CDF recu (valide): ${formatCdf(totalCdfReceived)} (${validatedCdf.length} tx)`,
    `- Total USD recu (valide): ${formatUsd(totalUsdReceived)} (${validatedUsd.length} tx)`,
    `- Commandes payees: ${paidOrders.length} | Attente: ${pendingOrders.length} | Expirees: ${expiredOrders.length}`,
    `- A revoir: ${manualReviewList.length} | Inattendus: ${unexpectedList.length} | Non rapproches: ${unmatchedList.length}`,
    ``,
    `B. PAYEURS CDF (${cdfPayers.length})`,
    ...(cdfPayers.length > 0
      ? cdfPayers.map(
          (p) => `- ${p.payerName} | ${p.payerPhone} | ${formatCdf(p.amount)} | ${p.transactionRef} | ${p.receivedAt}`,
        )
      : ['- Aucun paiement CDF valide']),
    ``,
    `C. PAYEURS USD (${usdPayers.length})`,
    ...(usdPayers.length > 0
      ? usdPayers.map(
          (p) => `- ${p.payerName} | ${formatUsd(p.amount)} | ${p.transactionRef} | ${p.receivedAt}`,
        )
      : ['- Aucun paiement USD valide']),
    ``,
    `D. ACTIVITE COMMERCIALE`,
    `- Livres vendus: ${totalBooksSold}`,
    ...(booksSold.length > 0
      ? booksSold.map(
          (b) => `- ${b.title} (${b.salesCount} vente(s)) : CDF ${formatCdf(b.revenueCdf)} | USD ${formatUsd(b.revenueUsd)}`,
        )
      : ['- Aucune vente de livre sur la periode']),
    `- Credits accordes: CDF ${formatCdf(creditsGrantedCdf)} | USD ${formatUsd(creditsGrantedUsd)}`,
    `- Surplus constates: CDF ${formatCdf(surplusCdf)} | USD ${formatUsd(surplusUsd)}`,
    `- Remboursements effectues: CDF ${formatCdf(refundsCompletedCdf)} | USD ${formatUsd(refundsCompletedUsd)}`,
    ``,
    `E. AUTRES CONFIRMATIONS (HORS VENTES)`,
    `- Inattendus (perso): ${unexpectedList.length}`,
    `- Non rapproches: ${unmatchedList.length}`,
    `- Rejetes: ${rejectedList.length}`,
    `- Doublons: ${duplicateList.length}`,
    `- Revue manuelle: ${manualReviewList.length}`,
  ];

  const smsText = sanitizeSmsAsciiText(lines.join('\n'));
  const smsParts = splitSmsIntoParts(smsText, smsMaxChars, { alwaysPaginate: true });

  return {
    reportDate,
    event: 'librairie_koeur_rapport',
    adminPhones,
    smsText,
    smsParts,
    metrics: {
      reportDate,
      timezone: 'Africa/Lubumbashi',
      totalCdfReceived,
      totalUsdReceived,
      transactionsCdfCount: validatedCdf.length,
      transactionsUsdCount: validatedUsd.length,
      paidOrdersCount: paidOrders.length,
      pendingOrdersCount: pendingOrders.length,
      expiredOrdersCount: expiredOrders.length,
      unexpectedCount: unexpectedList.length,
      unmatchedCount: unmatchedList.length,
      rejectedCount: rejectedList.length,
      duplicateCount: duplicateList.length,
      manualReviewCount: manualReviewList.length,
      totalBooksSold,
      creditsGrantedCdf,
      creditsGrantedUsd,
      surplusCdf,
      surplusUsd,
      refundsCompletedCdf,
      refundsCompletedUsd,
      cdfPayers,
      usdPayers,
      booksSold,
    },
  };
}
