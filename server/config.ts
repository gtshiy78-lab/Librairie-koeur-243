import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface FirebasePublicConfig {
  projectId: string;
}

function readFirebaseProjectId(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as FirebasePublicConfig;
      return parsed.projectId || '';
    }
  } catch {
    // Fallback to empty string if config file is missing
  }
  return '';
}

const EPHEMERAL_DOWNLOAD_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_PIN_HMAC_KEY = crypto.randomBytes(32);
const ADMIN_PIN_FORMAT_RE = /^\d{4}$/;

export function isValidAdminPinFormat(value: string): boolean {
  return ADMIN_PIN_FORMAT_RE.test(value);
}

/**
 * Verifies a 4-digit candidate PIN against process.env.ADMIN_PIN using a constant-time HMAC comparison.
 * Never logs or returns the configured PIN and has NO default fallback value.
 */
export function isAdminPinConfigured(): boolean {
  const configured = (process.env.ADMIN_PIN || '').trim();
  return isValidAdminPinFormat(configured);
}

export function verifyAdminPin(candidate: string): boolean {
  const configured = (process.env.ADMIN_PIN || '').trim();
  if (!isValidAdminPinFormat(configured)) return false;
  if (!isValidAdminPinFormat(candidate)) return false;

  const expectedDigest = crypto
    .createHmac('sha256', EPHEMERAL_PIN_HMAC_KEY)
    .update(configured, 'utf8')
    .digest();
  const candidateDigest = crypto
    .createHmac('sha256', EPHEMERAL_PIN_HMAC_KEY)
    .update(candidate, 'utf8')
    .digest();

  return crypto.timingSafeEqual(expectedDigest, candidateDigest);
}

export const ADMIN_ALLOWLIST_EMAILS = ['golusnmbuyitshiyombo@gmail.com'];

export const DEFAULT_PUBLIC_CONFIG = {
  appName: 'Librairie Kœur',
  beneficiaryName: 'Mampusu Genny',
  beneficiaryPhone: '0962159170',
  paymentWindowMinutes: 20,
  usdToCdfRate: 2850,
  supportedPrefixes: [
    '080',
    '081',
    '082',
    '083',
    '084',
    '085',
    '089',
    '090',
    '091',
    '096',
    '097',
    '098',
    '099',
  ],
  trustedSmsSenders: ['436'],
  dailyReportWebhookEvent: 'librairie_koeur_rapport',
  provisionalMacroIds: {
    clientsEvents: 'librairie-koeur-events-v1',
    dailyReport: 'librairie-koeur-daily-report-v2',
  },
  ussdGuides: [
    {
      operator: 'Airtel Money',
      steps: [
        'Composez *501# (à vérifier avant mise en production).',
        'Choisissez « Envoyer de l’argent » puis vers Airtel ou autre réseau.',
        'Saisissez le numéro bénéficiaire : 0962159170 (Mampusu Genny).',
        'Entrez le montant exact et la devise choisie, puis confirmez avec votre code PIN.',
      ],
    },
    {
      operator: 'M-Pesa (Vodacom)',
      steps: [
        'Composez *1222# (à vérifier avant mise en production).',
        'Sélectionnez « Envoyer argent » puis « Vers autre réseau » si nécessaire.',
        'Entrez le 0962159170 (Mampusu Genny), le montant exact et la devise.',
        'Validez la transaction avec votre code PIN M-Pesa.',
      ],
    },
    {
      operator: 'Orange Money',
      steps: [
        'Composez *144# (à vérifier avant mise en production).',
        'Choisissez « Transfert d’argent » (national / inter-réseau).',
        'Indiquez le 0962159170 (Mampusu Genny) et le montant exact.',
        'Confirmez avec votre code secret Orange Money.',
      ],
    },
  ],
};

export function getServerConfig() {
  const publicBaseUrl = (process.env.APP_PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const envDownloadSecret = (process.env.DOWNLOAD_TOKEN_SECRET || '').trim();
  const adminPhones = Array.from(
    new Set(
      [
        (process.env.ADMIN_PHONE_1 || '').trim(),
        (process.env.ADMIN_PHONE_2 || '').trim(),
      ].filter(Boolean),
    ),
  );

  return {
    port: Number(process.env.PORT || 3000),
    publicBaseUrl,
    confirmEndpointPath: '/api/macrodroid/confirm',
    macrodroidWebhookClientsUrl: (process.env.MACRODROID_WEBHOOK_CLIENTS_URL || '').trim(),
    macrodroidWebhookDailyReportUrl: (process.env.MACRODROID_WEBHOOK_DAILY_REPORT_URL || '').trim(),
    macrodroidWebhookSecret: (process.env.MACRODROID_WEBHOOK_SECRET || '').trim(),
    firebaseProjectId: readFirebaseProjectId(),
    adminPhones,
    adminPinConfigured: isAdminPinConfigured(),
    downloadTokenSecretConfigured: Boolean(envDownloadSecret),
    // Uses process.env.DOWNLOAD_TOKEN_SECRET for restart-stable tickets.
    // Falls back to an ephemeral random secret in memory only when unset (never a hardcoded fake secret).
    downloadTokenSecret: envDownloadSecret || EPHEMERAL_DOWNLOAD_SECRET,
  };
}

/**
 * Validates that an outbound webhook URL uses HTTPS and does not target private/loopback hosts.
 */
export function isSafeWebhookUrl(rawUrl: string): { ok: boolean; reason?: string } {
  if (!rawUrl) {
    return { ok: false, reason: 'URL de webhook non configurée.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'URL de webhook invalide.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Seules les URL HTTPS sont autorisées.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '169.254.169.254' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return { ok: false, reason: 'Hôte interne ou privé interdit.' };
  }
  return { ok: true };
}
