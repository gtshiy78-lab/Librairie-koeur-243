export type OutboundDeliveryStatus =
  | 'queued'
  | 'webhook_dispatched'
  | 'macrodroid_received'
  | 'sms_sent'
  | 'failed'
  | 'sent'; // Legacy value retained for previously persisted jobs / daily reports

export interface OutboundSmsDiagnostics {
  maskedPhone: string;
  hasPhone: boolean;
  hasSmsText: boolean;
  smsTextLength: number;
  adminPhonesCount?: number;
  maskedAdminPhones?: string[];
  hasSmsParts?: boolean;
  smsPartsCount?: number;
  totalTasksCount?: number;
  dispatchedTasksCount?: number;
  sentTasksCount?: number;
  failedTasksCount?: number;
  idempotencyKey?: string;
  orderId?: string;
  httpStatus?: number;
  responsePreview?: string;
  phoneConfirmedAt?: string;
  phoneError?: string;
}

export interface ClientSmsWebhookPayload extends Record<string, unknown> {
  phone: string;
  smsText: string;
  event: 'payment_instructions_sms' | 'validation_code_sms';
  macroId: string;
  orderId: string;
  jobId: string;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  sentAt: string;
}

/**
 * Masks a phone number for safe diagnostic logs (e.g. "0976774487" -> "09******87").
 */
export function maskPhoneForLogs(phone: string): string {
  const digits = String(phone || '').trim();
  if (digits.length < 4) return '****';
  if (digits.length <= 6) return `${digits.slice(0, 1)}***${digits.slice(-1)}`;
  return `${digits.slice(0, 2)}${'*'.repeat(digits.length - 4)}${digits.slice(-2)}`;
}

/**
 * Builds the canonical JSON payload expected by the MacroDroid macro
 * "Librairie Kœur - SMS clients" (keys: "phone" as string preserving leading 0, "smsText" as UTF-8 string).
 */
export function buildClientSmsPayload(params: {
  phone: string;
  smsText: string;
  eventType: 'payment_instructions_sms' | 'validation_code_sms';
  macroId: string;
  orderId: string;
  jobId: string;
  metadata?: Record<string, unknown>;
  sentAt?: string;
}): ClientSmsWebhookPayload {
  const cleanPhone = String(params.phone ?? '').replace(/\s+/g, '');
  const cleanText = String(params.smsText ?? '').trim();
  const idempotencyKey = `${params.eventType}:${params.orderId}`;

  return {
    phone: cleanPhone,
    smsText: cleanText,
    event: params.eventType,
    macroId: params.macroId,
    orderId: params.orderId,
    jobId: params.jobId,
    idempotencyKey,
    metadata: params.metadata || {},
    sentAt: params.sentAt || new Date().toISOString(),
  };
}

/**
 * Validates that a client SMS payload is complete and strictly preserves the leading zero.
 */
export function validateClientSmsPayload(payload: {
  phone: unknown;
  smsText: unknown;
}): { ok: boolean; error?: string } {
  if (typeof payload.phone !== 'string') {
    return { ok: false, error: 'Le champ "phone" doit être une chaîne de caractères.' };
  }
  const phone = payload.phone.trim();
  if (!/^0[0-9]{9}$/.test(phone)) {
    return {
      ok: false,
      error: 'Le champ "phone" doit contenir exactement 10 chiffres et commencer par 0.',
    };
  }
  if (typeof payload.smsText !== 'string' || payload.smsText.trim().length < 5) {
    return {
      ok: false,
      error: 'Le champ "smsText" est manquant ou vide.',
    };
  }
  if (payload.smsText.length > 1000) {
    return {
      ok: false,
      error: 'Le champ "smsText" dépasse la longueur maximale autorisée (1000 caractères).',
    };
  }
  return { ok: true };
}

/**
 * Truncates and sanitizes webhook response text so diagnostics never leak excessive or sensitive data.
 */
export function sanitizeResponsePreview(rawText: string, maxLen = 160): string {
  const collapsed = String(rawText || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/https?:\/\/trigger\.macrodroid\.com\/[^\s"']+/gi, '[webhook-url]')
    .trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed;
}

/**
 * Returns true if the job status represents a delivery already accepted by the webhook or phone,
 * meaning automatic/manual retry must NOT re-send the same SMS.
 */
export function isAlreadyDispatchedStatus(status: string): boolean {
  return (
    status === 'webhook_dispatched' ||
    status === 'macrodroid_received' ||
    status === 'sms_sent' ||
    status === 'sent'
  );
}
