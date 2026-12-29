import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  AuthenticatedRequest,
  requireAdminAuth,
  requireFirebaseAuth,
  requireMacrodroidSecret,
} from './server/auth';
import { getCanonicalBook } from './server/catalog';
import {
  ADMIN_ALLOWLIST_EMAILS,
  DEFAULT_PUBLIC_CONFIG,
  getServerConfig,
  isSafeWebhookUrl,
} from './server/config';
import {
  buildDailyReport,
  getLubumbashiNow,
  parseLubumbashiTimestamp,
} from './server/dailyReport';
import {
  buildClientSmsPayload,
  isAlreadyDispatchedStatus,
  maskPhoneForLogs,
  sanitizeResponsePreview,
  validateClientSmsPayload,
} from './server/macrodroidClient';
import {
  createDownloadTicket,
  generatePersonalizedPdf,
  verifyDownloadTicket,
} from './server/pdfGenerator';
import { reconcileConfirmation } from './server/reconciliation';
import {
  normalizeDrcPhone,
  normalizeName,
  normalizeTransactionRef,
  parseMobileMoneySms,
  parsePositiveNumber,
  verifySmsSender,
} from './server/smsParser';
import {
  KoeurDurableStore,
  type ConfirmationStatus,
  type InboundConfirmationRecord,
  type MirroredOrder,
  type OutboundSmsJob,
} from './server/store';

dotenv.config();

// --- Lightweight in-memory rate limit for authenticated SMS dispatch ---
const smsDispatchRateMap = new Map<string, number[]>();
function isRateLimited(key: string, maxPerMinute = 10): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (smsDispatchRateMap.get(key) || []).filter((ts) => ts >= windowStart);
  if (recent.length >= maxPerMinute) {
    smsDispatchRateMap.set(key, recent);
    return true;
  }
  recent.push(now);
  smsDispatchRateMap.set(key, recent);
  return false;
}

// --- Helpers ---
interface WebhookDispatchResult {
  ok: boolean;
  attempts: number;
  httpStatus?: number;
  responsePreview?: string;
  error?: string;
}

async function dispatchWebhookWithRetry(
  url: string,
  payload: Record<string, unknown>,
  secret: string,
  maxAttempts = 3,
): Promise<WebhookDispatchResult> {
  const safety = isSafeWebhookUrl(url);
  if (!safety.ok) {
    return { ok: false, attempts: 0, error: safety.reason };
  }

  let bodyJson: string;
  try {
    bodyJson = JSON.stringify(payload);
  } catch {
    return { ok: false, attempts: 0, error: 'Impossible de sérialiser le corps JSON.' };
  }

  let lastError = 'Erreur réseau';
  let lastStatus: number | undefined;
  let lastPreview: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 8000);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json, text/plain, */*',
      };
      if (secret) {
        headers['x-macrodroid-secret'] = secret;
      }
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: bodyJson,
        signal: controller.signal,
      });
      lastStatus = response.status;
      try {
        const rawText = await response.text();
        lastPreview = sanitizeResponsePreview(rawText, 160);
      } catch {
        lastPreview = '';
      }
      if (response.ok) {
        return {
          ok: true,
          attempts: attempt,
          httpStatus: lastStatus,
          responsePreview: lastPreview,
        };
      }
      lastError = `HTTP ${response.status}${lastPreview ? ` — ${lastPreview}` : ''}`;
      // Do not retry deterministic 4xx rejections (except 408 / 429)
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        return {
          ok: false,
          attempts: attempt,
          httpStatus: lastStatus,
          responsePreview: lastPreview,
          error: lastError,
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Erreur de connexion';
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return {
    ok: false,
    attempts: maxAttempts,
    httpStatus: lastStatus,
    responsePreview: lastPreview,
    error: lastError,
  };
}

// --- Validation Schemas ---
// Backward compatible with existing Macro 3 & Macro 4 payloads; senderNumber is optional/nullable.
const MacrodroidConfirmSchema = z.object({
  payerName: z.string().max(160).optional().default(''),
  payerPhone: z.string().max(25).optional().nullable(),
  senderNumber: z.string().max(40).optional().nullable(),
  amountReceived: z.union([z.number(), z.string().min(1)]),
  currency: z.enum(['CDF', 'USD']),
  transactionRef: z.string().min(3).max(100),
  receivedAt: z.string().max(80).optional(),
  rawSms: z.string().min(3).max(1200),
});

const DispatchClientSmsSchema = z.object({
  eventType: z.enum(['payment_instructions_sms', 'validation_code_sms']),
  orderId: z.string().regex(/^LK-[A-Za-z0-9_-]{3,80}$/),
  recipientPhone: z.string().regex(/^0[0-9]{9}$/),
  currency: z.enum(['CDF', 'USD']).optional(),
  amountDue: z.number().positive().max(50000000).optional(),
  message: z.string().min(5).max(800).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const MacrodroidSmsStatusSchema = z.object({
  jobId: z.string().min(3).max(80).optional(),
  orderId: z.string().regex(/^LK-[A-Za-z0-9_-]{3,80}$/).optional(),
  event: z.enum(['payment_instructions_sms', 'validation_code_sms']).optional(),
  status: z.enum(['macrodroid_received', 'sms_sent', 'failed']),
  error: z.string().max(240).optional(),
});

const MacrodroidReportStatusSchema = z.object({
  jobId: z.string().min(3).max(80).optional(),
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['macrodroid_received', 'sms_sent', 'failed']),
  error: z.string().max(240).optional(),
});

const DailyReportSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summaryText: z.string().min(5).max(8000).optional(),
  forceResend: z.boolean().optional().default(false),
  metrics: z.record(z.string(), z.unknown()).optional(),
});

const UNRESOLVED_MACRODROID_TOKEN_RE = /\{(?:lv|v|g|global|local|magic)=[^}]+\}/i;
function hasUnresolvedMacroToken(value: unknown): boolean {
  return typeof value === 'string' && UNRESOLVED_MACRODROID_TOKEN_RE.test(value);
}

const SyncOrdersSchema = z.object({
  orders: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        userId: z.string().min(1).max(128),
        userEmail: z.string().max(200),
        userName: z.string().max(140),
        currency: z.enum(['CDF', 'USD']),
        subtotal: z.number().nonnegative(),
        creditApplied: z.number().nonnegative(),
        amountDue: z.number().nonnegative(),
        payerPhone: z.string().max(25),
        payerName: z.string().max(140).optional(),
        status: z.enum(['pending_payment', 'needs_review', 'confirmed', 'expired']),
        expiresAtMs: z.number().positive(),
        items: z.array(
          z.object({
            bookId: z.string().max(128),
            title: z.string().max(200),
            unitPrice: z.number().nonnegative(),
          }),
        ),
        surplusAmount: z.number().nonnegative().optional(),
        surplusChoice: z.enum(['none', 'credit', 'refund']).optional(),
        refundStatus: z.enum(['none', 'pending', 'completed']).optional(),
        netRefundAmount: z.number().nonnegative().optional(),
        codeValidated: z.boolean().optional(),
        validationCodeHash: z.string().max(128).optional(),
        createdAtIso: z.string().max(80).optional(),
      }),
    )
    .max(500),
});

const AckConfirmationSchema = z.object({
  confirmationId: z.string().min(1).max(128),
});

const ManualReconcileSchema = z.object({
  confirmationId: z.string().min(1).max(128),
  newStatus: z.enum([
    'matched',
    'unmatched',
    'unexpected',
    'rejected',
    'manual_review',
  ]),
  matchedOrderId: z.string().max(128).optional().nullable(),
  note: z.string().min(2).max(500),
});

const DownloadTicketSchema = z.object({
  orderId: z.string().min(1).max(128),
  bookId: z.string().min(1).max(128),
  validationCode: z.string().regex(/^[0-9]{6}$/).optional(),
});

function formatServerMoney(amount: number, currency: 'CDF' | 'USD'): string {
  if (currency === 'USD') {
    return `${amount.toFixed(2).replace('.', ',')} USD`;
  }
  return `${Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FC`;
}

function getClientIpKey(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

export function createApp(store = new KoeurDurableStore()) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((_req: Request, res: Response, next) => {
    // Do NOT set X-Frame-Options because the preview runs inside an iframe.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '512kb' }));
  app.use((err: unknown, req: Request, res: Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      if (req.path === '/api/macrodroid/confirm') {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_malformed_json',
          newStatus: 'rejected',
          note: 'Corps JSON mal formé reçu sur /api/macrodroid/confirm (vérifiez l’échappement de rawSms dans MacroDroid).',
        });
      }
      res.status(400).json({
        status: 'rejected',
        paymentValidated: false,
        error: 'Corps JSON mal formé. Vérifiez l’échappement des guillemets et retours à la ligne.',
      });
      return;
    }
    next(err);
  });

  // Defense-in-depth: never expose private book PDFs or raw upload folders via HTTP
  app.use(['/private_books', '/assets/aistudio'], (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Ressource inaccessible.' });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      app: 'Librairie Kœur',
      timezone: 'Africa/Lubumbashi',
      currencyOrder: ['CDF', 'USD'],
    });
  });

  app.get('/api/public/config', (_req: Request, res: Response) => {
    const cfg = getServerConfig();
    res.json({
      ...DEFAULT_PUBLIC_CONFIG,
      publicBaseUrl: cfg.publicBaseUrl || null,
      confirmEndpointPath: cfg.confirmEndpointPath,
    });
  });

  /**
   * MacroDroid confirmation webhook endpoint:
   * POST /api/macrodroid/confirm
   * Protected by shared secret header "x-macrodroid-secret".
   * IMPORTANT: HTTP 202 Accepted explicitly means recorded for review/reconciliation,
   * NEVER an automatic validated payment.
   */
  app.post(
    '/api/macrodroid/confirm',
    (req: Request, res: Response, next) => {
      if (isRateLimited(`confirm_ip_${getClientIpKey(req)}`, 60)) {
        res.status(429).json({ error: 'Trop de requêtes sur le webhook. Patientez une minute.' });
        return;
      }
      next();
    },
    requireMacrodroidSecret,
    (req: Request, res: Response) => {
      const parsedBody = MacrodroidConfirmSchema.safeParse(req.body);
      if (!parsedBody.success) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_invalid_schema',
          newStatus: 'rejected',
          note: 'Charge utile MacroDroid invalide (champs obligatoires manquants ou incorrects).',
        });
        res.status(400).json({
          status: 'rejected',
          paymentValidated: false,
          error: 'Charge utile MacroDroid invalide.',
          details: parsedBody.error.flatten().fieldErrors,
        });
        return;
      }

      const input = parsedBody.data;
      if (
        hasUnresolvedMacroToken(input.transactionRef) ||
        hasUnresolvedMacroToken(input.rawSms) ||
        hasUnresolvedMacroToken(input.amountReceived) ||
        hasUnresolvedMacroToken(input.currency)
      ) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_unresolved_macro_var',
          newStatus: 'rejected',
          note: 'Variable MacroDroid non résolue ({lv=...}) détectée dans un champ obligatoire.',
        });
        res.status(400).json({
          status: 'rejected',
          paymentValidated: false,
          error: 'Variable MacroDroid non résolue détectée ({lv=...}) dans un champ obligatoire.',
        });
        return;
      }

      const rawAmount =
        typeof input.amountReceived === 'number'
          ? Number.isFinite(input.amountReceived) && input.amountReceived > 0
            ? input.amountReceived
            : null
          : parsePositiveNumber(input.amountReceived);

      const cleanRef = normalizeTransactionRef(input.transactionRef);

      if (!cleanRef || cleanRef.length < 3) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_invalid_ref',
          newStatus: 'rejected',
          note: 'Référence de transaction vide ou invalide après normalisation.',
        });
        res.status(400).json({
          status: 'rejected',
          paymentValidated: false,
          error: 'Référence de transaction invalide.',
        });
        return;
      }

      if (rawAmount === null || rawAmount <= 0) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_invalid_amount',
          transactionRef: cleanRef,
          newStatus: 'rejected',
          note: 'Montant reçu invalide (nul, négatif ou non numérique).',
        });
        res.status(400).json({
          status: 'rejected',
          paymentValidated: false,
          error: 'Montant reçu invalide (doit être strictement positif).',
        });
        return;
      }

      const isDuplicate = store.hasTransactionRef(cleanRef);
      if (isDuplicate) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_duplicate_ref',
          transactionRef: cleanRef,
          newStatus: 'duplicate',
          note: `Tentative de doublon bloquée pour la référence ${cleanRef}.`,
        });
        res.status(409).json({
          status: 'duplicate',
          paymentValidated: false,
          error: 'Cette référence de transaction a déjà été enregistrée.',
          transactionRef: cleanRef,
        });
        return;
      }

      const smsParsed = parseMobileMoneySms(input.rawSms);
      const cleanSenderInput =
        input.senderNumber && !hasUnresolvedMacroToken(input.senderNumber)
          ? input.senderNumber
          : null;
      const senderCheck = verifySmsSender(
        cleanSenderInput,
        DEFAULT_PUBLIC_CONFIG.trustedSmsSenders,
      );

      const cleanPhoneInput =
        input.payerPhone && !hasUnresolvedMacroToken(input.payerPhone)
          ? input.payerPhone
          : null;
      const normalizedPhone = cleanPhoneInput
        ? normalizeDrcPhone(cleanPhoneInput)
        : smsParsed.payerPhone;

      const cleanNameInput =
        input.payerName && !hasUnresolvedMacroToken(input.payerName)
          ? input.payerName
          : '';
      const rawName = (cleanNameInput || smsParsed.payerName || '').trim();
      const normalizedPayerName = rawName ? normalizeName(rawName) : '';

      const parsedTime = parseLubumbashiTimestamp(input.receivedAt);
      const receivedAtIso = parsedTime.iso;
      const receivedAtMs = parsedTime.ms;

      const decision = reconcileConfirmation(
        {
          transactionRef: cleanRef,
          currency: input.currency,
          amountReceived: rawAmount,
          payerName: normalizedPayerName,
          payerPhone: normalizedPhone,
          receivedAtMs,
          rawSms: input.rawSms.trim(),
          isMalformed: smsParsed.isMalformed,
          parseIssues: smsParsed.parseIssues,
          senderVerified: senderCheck.status,
          isDuplicate: false,
        },
        store.getMirroredOrders(),
      );

      const record: InboundConfirmationRecord = {
        id: `cnf_${crypto.randomBytes(6).toString('hex')}`,
        payerName: normalizedPayerName,
        payerPhone: normalizedPhone,
        amountReceived: rawAmount,
        currency: input.currency,
        transactionRef: cleanRef,
        receivedAt: receivedAtIso,
        rawSms: input.rawSms.trim(),
        senderNumber: senderCheck.normalizedSender,
        senderVerified: senderCheck.status,
        formatDetected: smsParsed.formatDetected,
        reconciliationStatus: decision.status,
        matchedOrderId: decision.matchedOrderId,
        candidateOrderIds: decision.candidateOrderIds,
        decisionReason: decision.reason,
        // Never report webhook ingestion alone as a validated payment to MacroDroid
        paymentValidated: decision.paymentValidated,
        acknowledged: false,
        ingestedAt: new Date().toISOString(),
      };

      store.addConfirmation(record, true);
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: 'reconciliation_engine',
        action: 'inbound_confirmation_classified',
        confirmationId: record.id,
        transactionRef: record.transactionRef,
        orderId: record.matchedOrderId || undefined,
        newStatus: record.reconciliationStatus,
        note: `${record.decisionReason} (senderVerified=${record.senderVerified}${parsedTime.assumedTimezone ? ', tz=UTC+2 supposé' : ''})`,
      });

      // HTTP 202 always means recorded for durable reconciliation/review, NOT payment confirmation
      res.status(202).json({
        status: 'accepted',
        message: 'Confirmation enregistrée pour rapprochement et vérification (paiement non validé automatiquement).',
        paymentValidated: false,
        reconciliationStatus: record.reconciliationStatus,
        senderVerified: record.senderVerified,
        decisionReason: record.decisionReason,
        candidateOrderIds: record.candidateOrderIds,
        confirmationId: record.id,
        transactionRef: record.transactionRef,
        formatDetected: record.formatDetected,
        receivedAtNormalized: receivedAtIso,
        receivedAtTimezoneAssumed: parsedTime.assumedTimezone,
      });
    },
  );

  /**
   * Optional phone-side callback from MacroDroid ("Librairie Kœur - SMS clients")
   * to confirm real device receipt or real SIM SMS send/failure.
   * Protected by shared secret header "x-macrodroid-secret".
   */
  app.post(
    '/api/macrodroid/sms-status',
    (req: Request, res: Response, next) => {
      if (isRateLimited(`sms_status_ip_${getClientIpKey(req)}`, 60)) {
        res.status(429).json({ error: 'Trop de requêtes de statut SMS.' });
        return;
      }
      next();
    },
    requireMacrodroidSecret,
    (req: Request, res: Response) => {
      const parsed = MacrodroidSmsStatusSchema.safeParse(req.body);
      if (!parsed.success || (!parsed.data.jobId && !parsed.data.orderId)) {
        res.status(400).json({ error: 'Statut SMS MacroDroid invalide (jobId ou orderId requis).' });
        return;
      }
      const { jobId, orderId, event, status, error } = parsed.data;
      const targetJob = store.getAllOutboundJobs().find((j) => {
        if (jobId && j.id === jobId) return true;
        if (orderId && (j.orderId === orderId || j.payload?.orderId === orderId)) {
          return event ? j.eventType === event : j.target === 'clients';
        }
        return false;
      });
      if (!targetJob) {
        res.status(404).json({ error: 'Demande SMS introuvable.' });
        return;
      }
      // Never downgrade a confirmed sms_sent back to macrodroid_received
      const nextStatus =
        targetJob.status === 'sms_sent' && status === 'macrodroid_received'
          ? 'sms_sent'
          : status;
      const sanitizedError = error ? sanitizeResponsePreview(error, 200) : undefined;
      store.updateOutboundJob(targetJob.id, {
        status: nextStatus,
        lastError: nextStatus === 'failed' ? sanitizedError || 'Échec signalé par le téléphone MacroDroid.' : undefined,
        diagnostics: {
          maskedPhone:
            targetJob.diagnostics?.maskedPhone ||
            maskPhoneForLogs(String(targetJob.payload?.phone || targetJob.recipientPhones[0] || '')),
          hasPhone: Boolean(targetJob.diagnostics?.hasPhone ?? targetJob.payload?.phone),
          hasSmsText: Boolean(targetJob.diagnostics?.hasSmsText ?? targetJob.payload?.smsText),
          smsTextLength:
            targetJob.diagnostics?.smsTextLength ??
            String(targetJob.payload?.smsText || '').length,
          idempotencyKey: targetJob.idempotencyKey,
          orderId: targetJob.orderId,
          httpStatus: targetJob.diagnostics?.httpStatus,
          responsePreview: targetJob.diagnostics?.responsePreview,
          phoneConfirmedAt: new Date().toISOString(),
          ...(sanitizedError ? { phoneError: sanitizedError } : {}),
        },
        updatedAt: new Date().toISOString(),
      });
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: 'macrodroid_phone',
        action: 'client_sms_status_callback',
        orderId: targetJob.orderId,
        note: `Job ${targetJob.id} -> ${nextStatus}${sanitizedError ? ` (${sanitizedError})` : ''}`,
      });
      res.json({ ok: true, jobId: targetJob.id, status: nextStatus });
    },
  );

  /**
   * Dispatches MacroDroid client SMS webhook (payment instructions or 6-digit validation code).
   * Always sends canonical JSON keys expected by MacroDroid: "phone" (string preserving leading 0)
   * and "smsText" (UTF-8 string). Never claims SMS sent merely because the webhook returned HTTP 2xx.
   */
  app.post(
    '/api/macrodroid/dispatch-client-sms',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUser?.uid || 'unknown';
      if (isRateLimited(`sms_${uid}`, 5)) {
        res.status(429).json({ error: 'Trop de requêtes SMS en une minute. Veuillez patienter.' });
        return;
      }

      const parsed = DispatchClientSmsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Données SMS invalides (numéro 10 chiffres commençant par 0 requis).' });
        return;
      }

      const { eventType, orderId, recipientPhone, currency, amountDue, message, metadata } =
        parsed.data;
      const cfg = getServerConfig();
      const email = req.authUser?.email?.toLowerCase() || '';
      const isAdminCaller = Boolean(
        req.authUser?.emailVerified && ADMIN_ALLOWLIST_EMAILS.includes(email),
      );
      const idempotencyKey = `${eventType}:${orderId}`;

      const mirrored = store.getMirroredOrders().find((o) => o.id === orderId);
      if (mirrored && !isAdminCaller && mirrored.userId !== uid) {
        res.status(403).json({ error: 'Cette commande ne vous appartient pas.' });
        return;
      }

      // Only verified admins can dispatch validation_code_sms
      let finalMessage = '';
      if (eventType === 'validation_code_sms') {
        if (!isAdminCaller) {
          res.status(403).json({ error: 'Seule l’administration peut envoyer un code de validation.' });
          return;
        }
        if (!message) {
          res.status(400).json({ error: 'Message de validation requis.' });
          return;
        }
        finalMessage = message.trim();
      } else {
        // Prevent SMS relay abuse: NEVER forward arbitrary client-supplied SMS text.
        const safeCurrency = currency || 'CDF';
        const authoritativeAmount = mirrored?.amountDue ?? amountDue;
        const authoritativeCurrency = mirrored?.currency ?? safeCurrency;
        if (!authoritativeAmount || authoritativeAmount <= 0) {
          res.status(400).json({ error: 'Montant de commande manquant ou invalide.' });
          return;
        }
        finalMessage = `Librairie Kœur — Commande ${orderId}. Montant exact : ${formatServerMoney(authoritativeAmount, authoritativeCurrency)}. Envoyez au ${DEFAULT_PUBLIC_CONFIG.beneficiaryPhone} (${DEFAULT_PUBLIC_CONFIG.beneficiaryName}) sous ${DEFAULT_PUBLIC_CONFIG.paymentWindowMinutes} min.`;
      }

      // Deduplicate ONLY jobs that already succeeded at webhook/phone level so failed/queued jobs can retry cleanly.
      const existingDispatchedJob = store.getOutboundJobs(250).find((j) => {
        if (j.eventType !== eventType) return false;
        const sameOrder = j.idempotencyKey === idempotencyKey || j.payload?.orderId === orderId;
        if (!sameOrder) return false;
        if (!isAlreadyDispatchedStatus(j.status)) return false;
        return Date.now() - new Date(j.createdAt).getTime() < 60 * 60 * 1000;
      });
      if (existingDispatchedJob) {
        res.status(200).json({
          status:
            existingDispatchedJob.status === 'sent'
              ? 'webhook_dispatched'
              : existingDispatchedJob.status,
          jobId: existingDispatchedJob.id,
          duplicateIgnored: true,
          message: 'Demande SMS déjà transmise pour cette commande.',
        });
        return;
      }

      const jobId = `job_${crypto.randomBytes(6).toString('hex')}`;
      const payload = buildClientSmsPayload({
        phone: recipientPhone,
        smsText: finalMessage,
        eventType,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.clientsEvents,
        orderId,
        jobId,
        metadata: eventType === 'validation_code_sms' ? metadata || {} : {},
      });

      const payloadCheck = validateClientSmsPayload(payload);
      if (!payloadCheck.ok) {
        res.status(400).json({ error: payloadCheck.error || 'Charge utile SMS invalide.' });
        return;
      }

      const maskedPhone = maskPhoneForLogs(payload.phone);
      const baseDiagnostics = {
        maskedPhone,
        hasPhone: true,
        hasSmsText: true,
        smsTextLength: payload.smsText.length,
        idempotencyKey,
        orderId,
      };

      const job: OutboundSmsJob = {
        id: jobId,
        target: 'clients',
        eventType,
        orderId,
        idempotencyKey,
        recipientPhones: [payload.phone],
        payload,
        status: 'queued',
        attempts: 0,
        diagnostics: baseDiagnostics,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (!cfg.macrodroidWebhookClientsUrl) {
        job.lastError = 'MACRODROID_WEBHOOK_CLIENTS_URL non configurée (mis en file d’attente).';
        store.addOutboundJob(job);
        console.info(
          `[MacroDroid SMS] queued job=${job.id} event=${eventType} order=${orderId} phone=${maskedPhone} hasPhone=true hasSmsText=true len=${payload.smsText.length} reason=missing_webhook_url`,
        );
        res.status(202).json({
          status: 'queued',
          jobId: job.id,
          diagnostics: baseDiagnostics,
          message: 'Commande enregistrée. Demande SMS en attente (URL MacroDroid à configurer).',
        });
        return;
      }

      const result = await dispatchWebhookWithRetry(
        cfg.macrodroidWebhookClientsUrl,
        payload,
        cfg.macrodroidWebhookSecret,
      );
      job.attempts = result.attempts;
      // HTTP 2xx from trigger.macrodroid.com only proves webhook acceptance, NOT actual phone SMS send.
      job.status = result.ok ? 'webhook_dispatched' : 'failed';
      job.lastError = result.error;
      job.diagnostics = {
        ...baseDiagnostics,
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        ...(result.responsePreview !== undefined ? { responsePreview: result.responsePreview } : {}),
      };
      job.updatedAt = new Date().toISOString();
      store.addOutboundJob(job);

      console.info(
        `[MacroDroid SMS] ${job.status} job=${job.id} event=${eventType} order=${orderId} phone=${maskedPhone} hasPhone=true hasSmsText=true len=${payload.smsText.length} http=${result.httpStatus ?? 'ERR'} attempts=${result.attempts}`,
      );

      res.status(result.ok ? 200 : 202).json({
        status: job.status,
        jobId: job.id,
        attempts: job.attempts,
        diagnostics: job.diagnostics,
        message: result.ok
          ? 'Demande SMS transmise au webhook MacroDroid (envoi sur le téléphone en attente de confirmation).'
          : 'Échec de transmission au webhook : demande conservée dans la file de réessai.',
      });
    },
  );

  /**
   * Optional phone-side callback from MacroDroid ("Librairie Kœur - Rapport quotidien")
   * to confirm device receipt or real admin SMS send/failure.
   */
  app.post(
    '/api/macrodroid/report-status',
    (req: Request, res: Response, next) => {
      if (isRateLimited(`report_status_ip_${getClientIpKey(req)}`, 30)) {
        res.status(429).json({ error: 'Trop de requêtes de statut rapport.' });
        return;
      }
      next();
    },
    requireMacrodroidSecret,
    (req: Request, res: Response) => {
      const parsed = MacrodroidReportStatusSchema.safeParse(req.body);
      if (!parsed.success || (!parsed.data.jobId && !parsed.data.reportDate)) {
        res.status(400).json({ error: 'Statut rapport invalide (jobId ou reportDate requis).' });
        return;
      }
      const { jobId, reportDate, status, error } = parsed.data;
      const targetJob = store.getAllOutboundJobs().find((j) => {
        if (j.target !== 'daily_report') return false;
        if (jobId && j.id === jobId) return true;
        if (reportDate && j.reportDate === reportDate) return true;
        return false;
      });
      if (!targetJob) {
        res.status(404).json({ error: 'Rapport introuvable.' });
        return;
      }
      const nextStatus =
        targetJob.status === 'sms_sent' && status === 'macrodroid_received'
          ? 'sms_sent'
          : status;
      const sanitizedError = error ? sanitizeResponsePreview(error, 200) : undefined;
      store.updateOutboundJob(targetJob.id, {
        status: nextStatus,
        lastError:
          nextStatus === 'failed'
            ? sanitizedError || 'Échec signalé par le téléphone MacroDroid.'
            : undefined,
        diagnostics: {
          maskedPhone:
            targetJob.diagnostics?.maskedPhone ||
            targetJob.recipientPhones.map((p) => maskPhoneForLogs(p)).join(', '),
          hasPhone: targetJob.recipientPhones.length > 0,
          hasSmsText: Boolean(targetJob.payload?.smsText),
          smsTextLength:
            targetJob.diagnostics?.smsTextLength ??
            String(targetJob.payload?.smsText || '').length,
          adminPhonesCount: targetJob.recipientPhones.length,
          maskedAdminPhones: targetJob.recipientPhones.map((p) => maskPhoneForLogs(p)),
          hasSmsParts: Array.isArray(targetJob.payload?.smsParts),
          smsPartsCount: targetJob.smsPartsCount,
          httpStatus: targetJob.diagnostics?.httpStatus,
          responsePreview: targetJob.diagnostics?.responsePreview,
          phoneConfirmedAt: new Date().toISOString(),
          ...(sanitizedError ? { phoneError: sanitizedError } : {}),
        },
        updatedAt: new Date().toISOString(),
      });
      if (targetJob.reportDate) {
        const storedReport = store
          .getDailyReports(90)
          .find((r) => r.reportDate === targetJob.reportDate);
        if (storedReport) {
          store.saveDailyReport(
            { ...storedReport, dispatchStatus: nextStatus },
            nextStatus === 'sms_sent' || nextStatus === 'macrodroid_received',
          );
        }
      }
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: 'macrodroid_phone',
        action: 'daily_report_status_callback',
        note: `Rapport ${targetJob.reportDate || targetJob.id} -> ${nextStatus}${sanitizedError ? ` (${sanitizedError})` : ''}`,
      });
      res.json({ ok: true, jobId: targetJob.id, reportDate: targetJob.reportDate, status: nextStatus });
    },
  );

  /**
   * Dispatches daily 18:00 Africa/Lubumbashi report webhook to admin phones.
   * Uses official event contract: "librairie_koeur_rapport".
   * Keeps smsText, smsParts, and metrics strictly synchronized from authoritative server data.
   * Deduplicates sends per reportDate unless forceResend=true.
   */
  app.post(
    '/api/macrodroid/send-daily-report',
    requireAdminAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const parsed = DailyReportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Contenu du rapport quotidien invalide.' });
        return;
      }

      const cfg = getServerConfig();
      const { reportDate, forceResend } = parsed.data;

      if (!forceResend && store.hasReportBeenSent(reportDate)) {
        res.status(409).json({
          status: 'already_sent',
          reportDate,
          error: `Le rapport du ${reportDate} a déjà été transmis aux administrateurs.`,
        });
        return;
      }

      const built = buildDailyReport({
        reportDate,
        confirmations: store.getAllConfirmations(),
        orders: store.getMirroredOrders(),
        adminPhones: cfg.adminPhones,
      });

      const jobId = `rpt_${crypto.randomBytes(6).toString('hex')}`;
      const payload: Record<string, unknown> = {
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
        jobId,
        reportDate,
        adminPhones: cfg.adminPhones,
        smsText: built.smsText,
        smsParts: built.smsParts,
        metrics: built.metrics,
        timezone: 'Africa/Lubumbashi',
        generatedAt: new Date().toISOString(),
      };

      const maskedAdmins = cfg.adminPhones.map((p) => maskPhoneForLogs(p));
      const baseDiagnostics = {
        maskedPhone: maskedAdmins.join(', ') || 'AUCUN',
        hasPhone: cfg.adminPhones.length > 0,
        hasSmsText: built.smsText.length > 0,
        smsTextLength: built.smsText.length,
        adminPhonesCount: cfg.adminPhones.length,
        maskedAdminPhones: maskedAdmins,
        hasSmsParts: built.smsParts.length > 0,
        smsPartsCount: built.smsParts.length,
      };

      const job: OutboundSmsJob = {
        id: jobId,
        target: 'daily_report',
        eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        recipientPhones: cfg.adminPhones,
        payload,
        status: 'queued',
        attempts: 0,
        diagnostics: baseDiagnostics,
        reportDate,
        smsPartsCount: built.smsParts.length,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (cfg.adminPhones.length === 0) {
        job.status = 'failed';
        job.lastError = 'Aucun numéro administrateur configuré (ADMIN_PHONE_1 requis).';
        store.addOutboundJob(job);
        store.saveDailyReport(
          {
            reportDate,
            totalOrders: built.metrics.paidOrdersCount,
            totalBooksSold: built.metrics.totalBooksSold,
            salesCdf: built.metrics.totalCdfReceived,
            salesUsd: built.metrics.totalUsdReceived,
            receivedCdf: built.metrics.totalCdfReceived,
            receivedUsd: built.metrics.totalUsdReceived,
            smsText: built.smsText,
            smsParts: built.smsParts,
            adminPhones: [],
            dispatchStatus: 'failed',
            createdAt: new Date().toISOString(),
          },
          false,
        );
        res.status(400).json({
          status: 'failed',
          jobId: job.id,
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          adminPhonesCount: 0,
          smsPartsCount: built.smsParts.length,
          error: job.lastError,
        });
        return;
      }

      if (!cfg.macrodroidWebhookDailyReportUrl) {
        job.lastError = 'MACRODROID_WEBHOOK_DAILY_REPORT_URL non configurée.';
        store.addOutboundJob(job);
        store.saveDailyReport(
          {
            reportDate,
            totalOrders: built.metrics.paidOrdersCount,
            totalBooksSold: built.metrics.totalBooksSold,
            salesCdf: built.metrics.totalCdfReceived,
            salesUsd: built.metrics.totalUsdReceived,
            receivedCdf: built.metrics.totalCdfReceived,
            receivedUsd: built.metrics.totalUsdReceived,
            smsText: built.smsText,
            smsParts: built.smsParts,
            adminPhones: cfg.adminPhones,
            dispatchStatus: 'queued',
            createdAt: new Date().toISOString(),
          },
          false,
        );
        res.status(202).json({
          status: 'queued',
          jobId: job.id,
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          adminPhonesCount: cfg.adminPhones.length,
          smsPartsCount: built.smsParts.length,
          diagnostics: baseDiagnostics,
          message: 'Rapport généré et mis en file d’attente (URL webhook rapport à configurer).',
        });
        return;
      }

      const result = await dispatchWebhookWithRetry(
        cfg.macrodroidWebhookDailyReportUrl,
        payload,
        cfg.macrodroidWebhookSecret,
      );
      job.attempts = result.attempts;
      // HTTP 2xx from trigger.macrodroid.com confirms webhook acceptance, NOT real admin SMS delivery.
      job.status = result.ok ? 'webhook_dispatched' : 'failed';
      job.lastError = result.error;
      job.diagnostics = {
        ...baseDiagnostics,
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        ...(result.responsePreview !== undefined ? { responsePreview: result.responsePreview } : {}),
      };
      job.updatedAt = new Date().toISOString();
      store.addOutboundJob(job);
      store.saveDailyReport(
        {
          reportDate,
          totalOrders: built.metrics.paidOrdersCount,
          totalBooksSold: built.metrics.totalBooksSold,
          salesCdf: built.metrics.totalCdfReceived,
          salesUsd: built.metrics.totalUsdReceived,
          receivedCdf: built.metrics.totalCdfReceived,
          receivedUsd: built.metrics.totalUsdReceived,
          smsText: built.smsText,
          smsParts: built.smsParts,
          adminPhones: cfg.adminPhones,
          dispatchStatus: job.status,
          createdAt: new Date().toISOString(),
        },
        result.ok,
      );

      console.info(
        `[MacroDroid Rapport] ${job.status} job=${job.id} date=${reportDate} admins=${cfg.adminPhones.length} parts=${built.smsParts.length} len=${built.smsText.length} http=${result.httpStatus ?? 'ERR'} attempts=${result.attempts}`,
      );

      res.status(result.ok ? 200 : 202).json({
        status: job.status,
        jobId: job.id,
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        adminPhonesCount: cfg.adminPhones.length,
        smsPartsCount: built.smsParts.length,
        attempts: job.attempts,
        diagnostics: job.diagnostics,
        message: result.ok
          ? 'Rapport quotidien transmis au webhook MacroDroid (envoi SMS sur le téléphone en attente de confirmation).'
          : 'Échec de transmission du rapport : conservé en file d’attente pour nouvelle tentative.',
      });
    },
  );

  /**
   * Admin sync endpoint so the Starter Tier backend has an accurate mirror of active orders
   * for deterministic reconciliation and 18:00 daily reports.
   */
  app.post(
    '/api/admin/sync-orders',
    requireAdminAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const parsed = SyncOrdersSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Format des commandes à synchroniser invalide.' });
        return;
      }
      const normalized: MirroredOrder[] = parsed.data.orders.map((o) => ({
        ...o,
        userName: normalizeName(o.userName),
        payerName: o.payerName ? normalizeName(o.payerName) : undefined,
      }));
      store.syncMirroredOrders(normalized);
      res.json({ ok: true, syncedCount: normalized.length });
    },
  );

  /**
   * Admin manual reconciliation decision with immutable audit trail.
   */
  app.post(
    '/api/admin/reconcile-confirmation',
    requireAdminAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const parsed = ManualReconcileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Décision de rapprochement invalide.' });
        return;
      }
      const { confirmationId, newStatus, matchedOrderId, note } = parsed.data;
      const existing = store.getConfirmationById(confirmationId);
      if (!existing) {
        res.status(404).json({ error: 'Confirmation introuvable.' });
        return;
      }

      const previousStatus: ConfirmationStatus = existing.reconciliationStatus;
      const updated = store.updateConfirmation(confirmationId, {
        reconciliationStatus: newStatus,
        matchedOrderId: newStatus === 'matched' ? matchedOrderId || existing.matchedOrderId : null,
        decisionReason: `[Revue admin] ${note}`,
        paymentValidated: newStatus === 'matched',
        acknowledged: true,
        reviewedBy: req.authUser?.email || 'admin',
        reviewedAt: new Date().toISOString(),
      });

      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: req.authUser?.email || 'admin',
        action: 'manual_reconciliation_decision',
        confirmationId,
        transactionRef: existing.transactionRef,
        orderId: (matchedOrderId || undefined) as string | undefined,
        previousStatus,
        newStatus,
        note,
      });

      res.json({ ok: true, confirmation: updated });
    },
  );

  /**
   * Admin integration status (strictly booleans — never exposes secrets or webhook URLs).
   */
  app.get(
    '/api/admin/integration-status',
    requireAdminAuth,
    (_req: AuthenticatedRequest, res: Response) => {
      const cfg = getServerConfig();
      const lub = getLubumbashiNow();
      res.json({
        lubumbashiNow: `${lub.date} ${lub.time}`,
        confirmEndpointExpected: cfg.publicBaseUrl
          ? `${cfg.publicBaseUrl}${cfg.confirmEndpointPath}`
          : `https://URL-PUBLIQUE-DE-L-APPLICATION${cfg.confirmEndpointPath}`,
        configured: {
          macro1ClientsWebhook: Boolean(cfg.macrodroidWebhookClientsUrl),
          macro2DailyReportWebhook: Boolean(cfg.macrodroidWebhookDailyReportUrl),
          macrodroidSecret: Boolean(cfg.macrodroidWebhookSecret),
          downloadTokenSecret: cfg.downloadTokenSecretConfigured,
          publicUrl: Boolean(cfg.publicBaseUrl),
          adminPhonesCount: cfg.adminPhones.length,
        },
        dailyReportWebhookEvent: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        provisionalMacroIds: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds,
        storeStats: store.getStats(),
        inboundConfirmations: store.getConfirmations(100),
        outboundJobs: store.getOutboundJobs(100).map((job) => {
          const isDailyReport = job.target === 'daily_report';
          const maskedAdmins = job.recipientPhones.map((p) => maskPhoneForLogs(p));
          const phoneValue = String(job.payload?.phone || job.payload?.recipientPhone || job.recipientPhones[0] || '');
          const textValue = String(job.payload?.smsText || job.payload?.message || '');
          return {
            id: job.id,
            target: job.target,
            eventType: job.eventType,
            orderId: job.orderId || (typeof job.payload?.orderId === 'string' ? job.payload.orderId : undefined),
            recipientPhones: maskedAdmins,
            status: job.status,
            attempts: job.attempts,
            lastError: job.lastError,
            diagnostics: {
              maskedPhone:
                job.diagnostics?.maskedPhone ||
                (isDailyReport ? maskedAdmins.join(', ') || 'AUCUN' : maskPhoneForLogs(phoneValue)),
              hasPhone: isDailyReport ? job.recipientPhones.length > 0 : Boolean(job.payload?.phone),
              hasSmsText: Boolean(job.payload?.smsText),
              smsTextLength: job.diagnostics?.smsTextLength ?? textValue.length,
              ...(isDailyReport
                ? {
                    adminPhonesCount: job.recipientPhones.length,
                    maskedAdminPhones: maskedAdmins,
                    hasSmsParts: Array.isArray(job.payload?.smsParts),
                    smsPartsCount: job.smsPartsCount,
                  }
                : {}),
              idempotencyKey: job.idempotencyKey,
              orderId: job.orderId || (typeof job.payload?.orderId === 'string' ? job.payload.orderId : undefined),
              httpStatus: job.diagnostics?.httpStatus,
              responsePreview: job.diagnostics?.responsePreview,
              phoneConfirmedAt: job.diagnostics?.phoneConfirmedAt,
              phoneError: job.diagnostics?.phoneError,
            },
            reportDate: job.reportDate,
            smsPartsCount: job.smsPartsCount,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
          };
        }),
        dailyReports: store.getDailyReports(30).map((r) => ({
          reportDate: r.reportDate,
          totalOrders: r.totalOrders,
          totalBooksSold: r.totalBooksSold,
          salesCdf: r.salesCdf,
          salesUsd: r.salesUsd,
          receivedCdf: r.receivedCdf,
          receivedUsd: r.receivedUsd,
          smsPartsCount: r.smsParts.length,
          dispatchStatus: r.dispatchStatus,
          createdAt: r.createdAt,
        })),
        auditLogs: store.getAuditLogs(100),
        lastScheduledDailyReportDate: store.getLastScheduledDailyReportDate(),
      });
    },
  );

  app.post(
    '/api/admin/ack-confirmation',
    requireAdminAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const parsed = AckConfirmationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Identifiant de confirmation invalide.' });
        return;
      }
      const id = parsed.data.confirmationId;
      const updated = store.updateConfirmation(id, { acknowledged: true });
      if (!updated) {
        res.status(404).json({ error: 'Confirmation introuvable.' });
        return;
      }
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: req.authUser?.email || 'admin',
        action: 'ack_confirmation',
        confirmationId: id,
        transactionRef: updated.transactionRef,
        note: 'Confirmation marquée comme traitée dans la console admin.',
      });
      res.json({ ok: true, id: updated.id });
    },
  );

  app.post(
    '/api/admin/retry-outbox',
    requireAdminAuth,
    async (_req: AuthenticatedRequest, res: Response) => {
      const cfg = getServerConfig();
      let retried = 0;
      let succeeded = 0;
      for (const job of store.getAllOutboundJobs()) {
        // Never retry jobs already accepted by MacroDroid webhook or confirmed sent by the phone.
        if (isAlreadyDispatchedStatus(job.status)) continue;
        const url =
          job.target === 'clients'
            ? cfg.macrodroidWebhookClientsUrl
            : cfg.macrodroidWebhookDailyReportUrl;
        if (!url) continue;

        let retryPayload: Record<string, unknown> = job.payload;
        if (job.target === 'clients') {
          const phone = String(job.payload?.phone || job.payload?.recipientPhone || job.recipientPhones[0] || '');
          const smsText = String(job.payload?.smsText || job.payload?.message || '');
          const orderId = String(job.orderId || job.payload?.orderId || 'LK-RETRY');
          if (job.eventType === 'payment_instructions_sms' || job.eventType === 'validation_code_sms') {
            retryPayload = buildClientSmsPayload({
              phone,
              smsText,
              eventType: job.eventType,
              macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.clientsEvents,
              orderId,
              jobId: job.id,
              metadata: (job.payload?.metadata as Record<string, unknown>) || {},
            });
          }
          const check = validateClientSmsPayload({
            phone: retryPayload.phone,
            smsText: retryPayload.smsText,
          });
          if (!check.ok) {
            store.updateOutboundJob(job.id, {
              status: 'failed',
              lastError: check.error,
              updatedAt: new Date().toISOString(),
            });
            continue;
          }
        }

        retried++;
        const resCall = await dispatchWebhookWithRetry(
          url,
          retryPayload,
          cfg.macrodroidWebhookSecret,
          2,
        );
        const nextStatus = resCall.ok ? 'webhook_dispatched' : 'failed';
        const maskedAdmins = job.recipientPhones.map((p) => maskPhoneForLogs(p));
        store.updateOutboundJob(job.id, {
          payload: retryPayload,
          attempts: job.attempts + resCall.attempts,
          status: nextStatus,
          lastError: resCall.error,
          diagnostics:
            job.target === 'clients'
              ? {
                  maskedPhone: maskPhoneForLogs(String(retryPayload.phone || '')),
                  hasPhone: true,
                  hasSmsText: true,
                  smsTextLength: String(retryPayload.smsText || '').length,
                  idempotencyKey: job.idempotencyKey,
                  orderId: job.orderId,
                  ...(resCall.httpStatus !== undefined ? { httpStatus: resCall.httpStatus } : {}),
                  ...(resCall.responsePreview !== undefined
                    ? { responsePreview: resCall.responsePreview }
                    : {}),
                }
              : {
                  maskedPhone: maskedAdmins.join(', ') || 'AUCUN',
                  hasPhone: job.recipientPhones.length > 0,
                  hasSmsText: Boolean(retryPayload.smsText),
                  smsTextLength: String(retryPayload.smsText || '').length,
                  adminPhonesCount: job.recipientPhones.length,
                  maskedAdminPhones: maskedAdmins,
                  hasSmsParts: Array.isArray(retryPayload.smsParts),
                  smsPartsCount: job.smsPartsCount,
                  ...(resCall.httpStatus !== undefined ? { httpStatus: resCall.httpStatus } : {}),
                  ...(resCall.responsePreview !== undefined
                    ? { responsePreview: resCall.responsePreview }
                    : {}),
                },
          updatedAt: new Date().toISOString(),
        });
        if (job.target === 'daily_report' && job.reportDate) {
          const existingReport = store
            .getDailyReports(90)
            .find((r) => r.reportDate === job.reportDate);
          if (existingReport) {
            store.saveDailyReport(
              { ...existingReport, dispatchStatus: nextStatus },
              resCall.ok,
            );
          }
        }
        if (resCall.ok) succeeded++;
      }
      res.json({ retried, succeeded });
    },
  );

  /**
   * Issues a short-lived (2-minute) HMAC download ticket for authenticated verified purchases.
   * Strictly checks canonical catalog allowlist, order ownership, confirmed payment state,
   * and item inclusion on the server (never trusts client-supplied book metadata).
   */
  app.post(
    '/api/downloads/ticket',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      if (!req.authUser) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      if (isRateLimited(`ticket_${req.authUser.uid}`, 10)) {
        res.status(429).json({ error: 'Trop de demandes de téléchargement. Veuillez patienter.' });
        return;
      }

      const parsed = DownloadTicketSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Paramètres de téléchargement invalides.' });
        return;
      }

      const canonicalBook = getCanonicalBook(parsed.data.bookId);
      if (!canonicalBook) {
        res.status(404).json({ error: 'Livre introuvable dans le catalogue officiel.' });
        return;
      }

      const isAdminCaller = Boolean(
        req.authUser.emailVerified &&
          ADMIN_ALLOWLIST_EMAILS.includes(req.authUser.email.toLowerCase()),
      );

      if (!isAdminCaller) {
        const order = store.getMirroredOrders().find((o) => o.id === parsed.data.orderId);
        if (!order || order.userId !== req.authUser.uid) {
          res.status(403).json({
            error: 'Commande introuvable ou non associée à votre compte.',
          });
          return;
        }
        if (order.status !== 'confirmed') {
          res.status(403).json({
            error: 'Le téléchargement est réservé aux commandes confirmées.',
          });
          return;
        }
        const ownsBook = order.items.some((item) => item.bookId === canonicalBook.id);
        if (!ownsBook) {
          res.status(403).json({
            error: 'Ce livre ne figure pas dans la commande sélectionnée.',
          });
          return;
        }
        if (order.codeValidated === false && order.validationCodeHash) {
          const submitted = parsed.data.validationCode
            ? crypto.createHash('sha256').update(parsed.data.validationCode).digest('hex')
            : '';
          const a = Buffer.from(submitted, 'utf8');
          const b = Buffer.from(order.validationCodeHash, 'utf8');
          if (!submitted || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            res.status(403).json({
              error: 'Veuillez d’abord valider votre code à 6 chiffres reçu par SMS.',
            });
            return;
          }
        }
      }

      const ticket = createDownloadTicket({
        uid: req.authUser.uid,
        orderId: parsed.data.orderId,
        bookId: canonicalBook.id,
        title: canonicalBook.title,
        author: canonicalBook.author,
        publisher: canonicalBook.publisher,
        year: canonicalBook.year,
        synopsis: canonicalBook.synopsis,
        excerpt: canonicalBook.excerpt,
        customerName: req.authUser.name,
        customerEmail: req.authUser.email,
      });
      res.json({
        ticket,
        downloadUrl: `/api/downloads/pdf?ticket=${encodeURIComponent(ticket)}`,
        expiresInSeconds: 120,
      });
    },
  );

  /**
   * Streams a freshly generated nominatively watermarked PDF edition.
   * No public permanent PDF URLs are ever exposed.
   */
  app.get('/api/downloads/pdf', async (req: Request, res: Response) => {
    if (isRateLimited(`pdf_${getClientIpKey(req)}`, 30)) {
      res.status(429).json({ error: 'Trop de téléchargements simultanés. Veuillez patienter.' });
      return;
    }
    const ticketStr = String(req.query.ticket || '');
    const payload = verifyDownloadTicket(ticketStr);
    if (!payload) {
      res.status(403).json({
        error:
          'Lien de téléchargement expiré ou non autorisé. Veuillez relancer depuis votre commande.',
      });
      return;
    }
    try {
      const bytes = await generatePersonalizedPdf(payload);
      const safeFilename = payload.title
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .toLowerCase();
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="librairie-koeur-${safeFilename}.pdf"`,
      );
      res.setHeader('Cache-Control', 'no-store, private');
      res.send(Buffer.from(bytes));
    } catch {
      res.status(500).json({ error: 'Impossible de générer le PDF pour le moment.' });
    }
  });

  return app;
}

function startDailyReportScheduler(store: KoeurDurableStore) {
  let lastAutoAttemptMs = 0;
  let lastQueuedLogDate = '';

  setInterval(async () => {
    const lub = getLubumbashiNow();
    if (lub.time < '18:00') return;
    if (store.getLastScheduledDailyReportDate() === lub.date) return;
    if (store.hasReportBeenSent(lub.date)) {
      store.setLastScheduledDailyReportDate(lub.date);
      return;
    }

    const nowMs = Date.now();
    // Retry cooldown: avoid spamming webhook/logs every 30s if a transient failure occurs
    if (nowMs - lastAutoAttemptMs < 15 * 60 * 1000) return;

    const cfg = getServerConfig();
    if (!cfg.macrodroidWebhookDailyReportUrl || cfg.adminPhones.length === 0) {
      if (lastQueuedLogDate !== lub.date) {
        lastQueuedLogDate = lub.date;
        const built = buildDailyReport({
          reportDate: lub.date,
          confirmations: store.getAllConfirmations(),
          orders: store.getMirroredOrders(),
          adminPhones: cfg.adminPhones,
        });
        store.saveDailyReport(
          {
            reportDate: lub.date,
            totalOrders: built.metrics.paidOrdersCount,
            totalBooksSold: built.metrics.totalBooksSold,
            salesCdf: built.metrics.totalCdfReceived,
            salesUsd: built.metrics.totalUsdReceived,
            receivedCdf: built.metrics.totalCdfReceived,
            receivedUsd: built.metrics.totalUsdReceived,
            smsText: built.smsText,
            smsParts: built.smsParts,
            adminPhones: cfg.adminPhones,
            dispatchStatus: cfg.adminPhones.length === 0 ? 'failed' : 'queued',
            createdAt: new Date().toISOString(),
          },
          false,
        );
      }
      return;
    }

    lastAutoAttemptMs = nowMs;
    const built = buildDailyReport({
      reportDate: lub.date,
      confirmations: store.getAllConfirmations(),
      orders: store.getMirroredOrders(),
      adminPhones: cfg.adminPhones,
    });

    const jobId = `sched_${crypto.randomBytes(5).toString('hex')}`;
    const payload: Record<string, unknown> = {
      event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
      macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
      jobId,
      reportDate: lub.date,
      adminPhones: cfg.adminPhones,
      smsText: built.smsText,
      smsParts: built.smsParts,
      metrics: built.metrics,
      timezone: 'Africa/Lubumbashi',
      generatedAt: new Date().toISOString(),
    };

    const maskedAdmins = cfg.adminPhones.map((p) => maskPhoneForLogs(p));
    const resCall = await dispatchWebhookWithRetry(
      cfg.macrodroidWebhookDailyReportUrl,
      payload,
      cfg.macrodroidWebhookSecret,
      3,
    );
    const jobStatus = resCall.ok ? 'webhook_dispatched' : 'failed';
    const job: OutboundSmsJob = {
      id: jobId,
      target: 'daily_report',
      eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
      recipientPhones: cfg.adminPhones,
      payload,
      status: jobStatus,
      attempts: resCall.attempts,
      lastError: resCall.error,
      diagnostics: {
        maskedPhone: maskedAdmins.join(', '),
        hasPhone: true,
        hasSmsText: built.smsText.length > 0,
        smsTextLength: built.smsText.length,
        adminPhonesCount: cfg.adminPhones.length,
        maskedAdminPhones: maskedAdmins,
        hasSmsParts: built.smsParts.length > 0,
        smsPartsCount: built.smsParts.length,
        ...(resCall.httpStatus !== undefined ? { httpStatus: resCall.httpStatus } : {}),
        ...(resCall.responsePreview !== undefined ? { responsePreview: resCall.responsePreview } : {}),
      },
      reportDate: lub.date,
      smsPartsCount: built.smsParts.length,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.addOutboundJob(job);
    store.saveDailyReport(
      {
        reportDate: lub.date,
        totalOrders: built.metrics.paidOrdersCount,
        totalBooksSold: built.metrics.totalBooksSold,
        salesCdf: built.metrics.totalCdfReceived,
        salesUsd: built.metrics.totalUsdReceived,
        receivedCdf: built.metrics.totalCdfReceived,
        receivedUsd: built.metrics.totalUsdReceived,
        smsText: built.smsText,
        smsParts: built.smsParts,
        adminPhones: cfg.adminPhones,
        dispatchStatus: jobStatus,
        createdAt: new Date().toISOString(),
      },
      resCall.ok,
    );
    if (resCall.ok) {
      store.setLastScheduledDailyReportDate(lub.date);
    }
    console.info(
      `[MacroDroid Rapport 18h] ${jobStatus} job=${jobId} date=${lub.date} admins=${cfg.adminPhones.length} parts=${built.smsParts.length} http=${resCall.httpStatus ?? 'ERR'} attempts=${resCall.attempts}`,
    );
  }, 30_000);
}

async function startServer() {
  const cfg = getServerConfig();
  const store = new KoeurDurableStore();
  const app = createApp(store);
  const isProd = process.env.NODE_ENV === 'production';

  startDailyReportScheduler(store);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(cfg.port, '0.0.0.0', () => {
    console.log(`[Librairie Kœur] Serveur prêt sur le port ${cfg.port}`);
  });
}

const isMainModule = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Échec du démarrage serveur:', err);
    process.exit(1);
  });
}
