export async function sha256Hex(value: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(value);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const bytes = Array.from(new Uint8Array(hashBuffer));
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateSixDigitCode(): string {
  const array = new Uint32Array(1);
  crypto.getRandomValues(array);
  return String(100000 + (array[0] % 900000));
}

export function normalizeName(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export interface PhoneValidationResult {
  valid: boolean;
  prefix: string;
  warning?: string;
  error?: string;
}

/**
 * Validates DRC 10-digit mobile number starting with 0 against configurable operator prefixes.
 * Note: prefixes are NOT treated as absolute proof of operator because of number portability.
 */
export function validateDrcPhone(
  rawPhone: string,
  supportedPrefixes: string[],
): PhoneValidationResult {
  const cleaned = rawPhone.replace(/\s+/g, '');
  if (!/^[0-9]+$/.test(cleaned)) {
    return {
      valid: false,
      prefix: '',
      error: 'Le numéro doit contenir uniquement des chiffres (ex. 0991234567).',
    };
  }
  if (!cleaned.startsWith('0')) {
    return {
      valid: false,
      prefix: cleaned.slice(0, 3),
      error: 'Le numéro doit commencer par 0 (ex. 081, 089, 097, 099…).',
    };
  }
  if (cleaned.length !== 10) {
    return {
      valid: false,
      prefix: cleaned.slice(0, 3),
      error: 'Le numéro doit comporter exactement 10 chiffres.',
    };
  }
  const prefix = cleaned.slice(0, 3);
  if (!supportedPrefixes.includes(prefix)) {
    return {
      valid: false,
      prefix,
      error: `Le préfixe ${prefix} n’est pas encore pris en charge dans la configuration.`,
    };
  }
  return {
    valid: true,
    prefix,
    warning:
      'En raison de la portabilité des numéros, le préfixe est indicatif : sélectionnez bien votre opérateur réel lors du paiement USSD.',
  };
}

export function formatMoney(amount: number, currency: 'USD' | 'CDF'): string {
  if (currency === 'USD') {
    return `${amount.toFixed(2).replace('.', ',')} $`;
  }
  const rounded = Math.round(amount);
  return `${rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FC`;
}

export function convertUsdToCdf(usd: number, rate: number): number {
  return Math.round((usd * rate) / 500) * 500;
}

export function convertCdfToUsd(cdf: number, rate: number): number {
  if (!Number.isFinite(cdf) || cdf <= 0) return 0;
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 2850;
  return Math.max(0.01, Math.round((cdf / safeRate) * 100) / 100);
}

export function formatRemainingTime(msRemaining: number): string {
  const clamped = Math.max(0, Math.floor(msRemaining / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function sanitizeDocId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}
