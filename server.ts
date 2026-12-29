import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  AdminSessionManager,
  clearAdminSessionCookie,
  isSameOriginRequest,
  setAdminSessionCookie,
  type AdminSessionManagerOptions,
} from './server/adminSession';
import {
  AuthenticatedRequest,
  createRequireAdminAuth,
  hasValidAdminSession,
  requireFirebaseAuth,
  requireMacrodroidSecret,
} from './server/auth';
import { getCanonicalBook } from './server/catalog';
import {
  DEFAULT_PUBLIC_CONFIG,
  getServerConfig,
  isSafeWebhookUrl,
  verifyAdminPin,
} from './server/config';
import {
  buildDailyReport,
  getLubumbashiNow,
  parseLubumbashiTimestamp,
} from './server/dailyReport';
import {
  aggregateDailyReportJobStatus,
  buildDailyReportSmsTasks,
  computeDailyReportBackoffMs,
  DAILY_REPORT_SMS_PAUSE_MS,
  dispatchDailyReportTasksSequentially,
  normalizeAdminPhonesList,
} from './server/dailyReportDispatcher';
import {
  isAlreadyDispatchedStatus,
  maskPhoneForLogs,
  sanitizeResponsePreview,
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
// Supports both pre-extracted fields and rawSms-only forwarding from MacroDroid (senderNumber + rawSms).
const MacrodroidConfirmSchema = z.object({
  payerName: z.string().max(160).optional().default(''),
  payerPhone: z.string().max(25).optional().nullable(),
  senderNumber: z.string().max(40).optional().nullable(),
  amountReceived: z.union([z.number(), z.string().min(1)]).optional().nullable(),
  currency: z.enum(['CDF', 'USD']).optional().nullable(),
  transactionRef: z.string().max(100).optional().nullable(),
  receivedAt: z.string().max(80).optional(),
  rawSms: z.string().min(3).max(1200),
});

const RegisterOrderSchema = z.object({
  id: z.string().regex(/^LK-[A-Za-z0-9_-]{3,80}$/),
  currency: z.enum(['CDF', 'USD']),
  subtotal: z.number().positive().max(50000000),
  creditApplied: z.number().nonnegative().max(50000000),
  amountDue: z.number().nonnegative().max(50000000),
  payerPhone: z.string().regex(/^0[0-9]{9}$/),
  payerName: z.string().max(120).optional(),
  items: z
    .array(
      z.object({
        bookId: z.string().min(1).max(128),
        title: z.string().min(1).max(200),
        unitPrice: z.number().positive().max(50000000),
      }),
    )
    .min(1)
    .max(25),
});

const MacrodroidSmsStatusSchema = z.object({
  jobId: z.string().min(3).max(80).optional(),
  orderId: z.string().regex(/^LK-[A-Za-z0-9_-]{3,80}$/).optional(),
  event: z.enum(['payment_instructions_sms', 'validation_code_sms']).optional(),
  status: z.enum(['macrodroid_received', 'sms_sent', 'failed']),
  error: z.string().max(240).optional(),
});

const MacrodroidReportStatusSchema = z.object({
  jobId: z.string().min(3).max(100),
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  messageId: z.string().min(3).max(140),
  messageIndex: z.number().int().positive(),
  totalMessages: z.number().int().positive(),
  status: z.enum(['message_sent', 'failed']),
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

function getClientIpKey(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

export function createApp(
  store = new KoeurDurableStore(),
  options?: { adminSession?: AdminSessionManagerOptions },
) {
  const app = express();
  const adminSessions = new AdminSessionManager(options?.adminSession);
  const requireAdminAuth = createRequireAdminAuth(adminSessions);

  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req: Request, res: Response, next) => {
    // Do NOT set X-Frame-Options because the preview runs inside an iframe.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (
      req.path === '/administration' ||
      req.path.startsWith('/administration/') ||
      req.path.startsWith('/api/admin/') ||
      req.path === '/api/macrodroid/send-daily-report'
    ) {
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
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

  // --- Dedicated Admin PIN Authentication Routes ---
  app.get('/api/admin/auth/session', (req: Request, res: Response) => {
    const cfg = getServerConfig();
    if (!cfg.adminPinConfigured) {
      res.json({
        configured: false,
        authenticated: false,
      });
      return;
    }
    const session = adminSessions.getSessionFromRequest(req);
    if (!session) {
      res.json({
        configured: true,
        authenticated: false,
      });
      return;
    }
    res.json({
      configured: true,
      authenticated: true,
      expiresAtMs: session.expiresAtMs,
    });
  });

  app.post('/api/admin/auth/login', async (req: Request, res: Response) => {
    if (!isSameOriginRequest(req)) {
      res.status(403).json({ error: 'Origine de requête non autorisée.' });
      return;
    }
    const cfg = getServerConfig();
    if (!cfg.adminPinConfigured) {
      res.status(503).json({
        error:
          'ADMIN_PIN non configuré côté serveur (4 chiffres requis). L’accès administratif est désactivé.',
      });
      return;
    }
    const ipKey = getClientIpKey(req);
    const rate = adminSessions.checkRateLimit(ipKey);
    if (rate.limited) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: 'Trop de tentatives. Réessayez plus tard.',
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      return;
    }

    const rawPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!verifyAdminPin(rawPin)) {
      adminSessions.recordFailure(ipKey);
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: 'admin_login',
        action: 'admin_pin_login_failed',
        note: `Tentative de connexion PIN refusée (ip=${ipKey}).`,
      });
      const delayMs = adminSessions.getFailedAttemptDelayMs();
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      res.status(401).json({ error: 'Code PIN incorrect.' });
      return;
    }

    adminSessions.clearIpFailures(ipKey);
    const { token, session } = adminSessions.createSession(ipKey);
    setAdminSessionCookie(req, res, token, adminSessions.getTtlMs());
    store.appendAuditLog({
      id: `aud_${crypto.randomBytes(5).toString('hex')}`,
      at: new Date().toISOString(),
      actor: 'admin_session',
      action: 'admin_pin_login_success',
      note: 'Session administrative ouverte par code PIN.',
    });
    res.json({
      authenticated: true,
      expiresAtMs: session.expiresAtMs,
    });
  });

  app.post('/api/admin/auth/logout', (req: Request, res: Response) => {
    if (!isSameOriginRequest(req)) {
      res.status(403).json({ error: 'Origine de requête non autorisée.' });
      return;
    }
    const revoked = adminSessions.revokeSessionFromRequest(req);
    clearAdminSessionCookie(req, res);
    if (revoked) {
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: new Date().toISOString(),
        actor: 'admin_session',
        action: 'admin_pin_logout',
        note: 'Session administrative fermée manuellement.',
      });
    }
    res.json({ ok: true, authenticated: false });
  });

  /**
   * Admin server-side overview snapshot (protected by PIN session).
   * Exposes server-mirrored orders and daily reports without requiring Firebase admin token.
   */
  app.get('/api/admin/overview', requireAdminAuth, (_req: AuthenticatedRequest, res: Response) => {
    store.expireOverdueMirroredOrders();
    const orders = store.getMirroredOrders().map((o) => ({
      id: o.id,
      userId: o.userId,
      userEmail: o.userEmail,
      userName: o.userName,
      currency: o.currency,
      subtotal: o.subtotal,
      creditApplied: o.creditApplied,
      amountDue: o.amountDue,
      payerPhone: o.payerPhone,
      ...(o.payerName ? { payerName: o.payerName } : {}),
      status: o.status,
      expiresAtMs: o.expiresAtMs,
      items: o.items,
      surplusAmount: o.surplusAmount ?? 0,
      surplusChoice: o.surplusChoice ?? 'none',
      refundStatus: o.refundStatus ?? 'none',
      netRefundAmount: o.netRefundAmount ?? 0,
      codeValidated: Boolean(o.codeValidated),
      createdAtIso: o.createdAtIso,
    }));
    const dailyReports = store.getDailyReports(30).map((r) => ({
      reportDate: r.reportDate,
      totalOrders: r.totalOrders,
      totalBooksSold: r.totalBooksSold,
      salesUsd: r.salesUsd,
      salesCdf: r.salesCdf,
      receivedUsd: r.receivedUsd,
      receivedCdf: r.receivedCdf,
      summaryText: r.smsText,
      dispatchStatus: r.dispatchStatus,
      createdAt: r.createdAt,
    }));
    res.json({ orders, dailyReports });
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

      // Always parse the raw SMS on the server; extracted webhook fields are only optional hints.
      const smsParsed = parseMobileMoneySms(input.rawSms);

      // Determine transaction reference (provided hint OR extracted from rawSms)
      const explicitRefProvided =
        typeof input.transactionRef === 'string' && input.transactionRef.trim().length > 0;
      const cleanRef = explicitRefProvided
        ? normalizeTransactionRef(input.transactionRef!)
        : smsParsed.transactionRef || '';

      if (explicitRefProvided && (!cleanRef || cleanRef.length < 3)) {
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

      // Determine amount (provided hint OR extracted from rawSms)
      const explicitAmountProvided =
        input.amountReceived !== undefined &&
        input.amountReceived !== null &&
        String(input.amountReceived).trim() !== '';
      const rawAmount = explicitAmountProvided
        ? typeof input.amountReceived === 'number'
          ? Number.isFinite(input.amountReceived) && input.amountReceived > 0
            ? input.amountReceived
            : null
          : parsePositiveNumber(String(input.amountReceived))
        : smsParsed.amountReceived;

      if (explicitAmountProvided && (rawAmount === null || rawAmount <= 0)) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_webhook',
          action: 'inbound_invalid_amount',
          transactionRef: cleanRef || undefined,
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

      const resolvedCurrency = input.currency || smsParsed.currency || 'CDF';

      // If no reference could be obtained at all from either payload or rawSms, record as rejected for audit
      if (!cleanRef || !rawAmount || rawAmount <= 0 || !smsParsed.currency && !input.currency) {
        const rejectedRecord: InboundConfirmationRecord = {
          id: `cnf_${crypto.randomBytes(6).toString('hex')}`,
          payerName: normalizeName(input.payerName || smsParsed.payerName || ''),
          payerPhone: smsParsed.payerPhone,
          amountReceived: rawAmount && rawAmount > 0 ? rawAmount : 0,
          currency: resolvedCurrency,
          transactionRef: cleanRef || `INVALID_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          receivedAt: parseLubumbashiTimestamp(input.receivedAt).iso,
          rawSms: input.rawSms.trim(),
          senderNumber: verifySmsSender(
            input.senderNumber && !hasUnresolvedMacroToken(input.senderNumber)
              ? input.senderNumber
              : null,
            DEFAULT_PUBLIC_CONFIG.trustedSmsSenders,
          ).normalizedSender,
          senderVerified: verifySmsSender(
            input.senderNumber && !hasUnresolvedMacroToken(input.senderNumber)
              ? input.senderNumber
              : null,
            DEFAULT_PUBLIC_CONFIG.trustedSmsSenders,
          ).status,
          formatDetected: smsParsed.formatDetected,
          reconciliationStatus: 'rejected',
          matchedOrderId: null,
          candidateOrderIds: [],
          decisionReason: `SMS mal formé ou informations manquantes : ${smsParsed.parseIssues.join(' ') || 'référence/montant/devise introuvables.'}`,
          paymentValidated: false,
          acknowledged: false,
          ingestedAt: new Date().toISOString(),
        };
        store.addConfirmation(rejectedRecord, false);
        res.status(202).json({
          status: 'accepted',
          message: 'SMS enregistré comme rejeté (informations insuffisantes ou format invalide).',
          paymentValidated: false,
          reconciliationStatus: 'rejected',
          senderVerified: rejectedRecord.senderVerified,
          decisionReason: rejectedRecord.decisionReason,
          confirmationId: rejectedRecord.id,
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

      // Always enforce overdue 20-minute expiration before reconciling
      store.expireOverdueMirroredOrders();

      const decision = reconcileConfirmation(
        {
          transactionRef: cleanRef,
          currency: resolvedCurrency,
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
        currency: resolvedCurrency,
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
        // Server reconciliation decision (never taken by MacroDroid)
        paymentValidated: decision.paymentValidated,
        acknowledged: false,
        ingestedAt: new Date().toISOString(),
      };

      store.addConfirmation(record, true);

      // Reflect server-side reconciliation outcome durably on the mirrored order(s)
      if (decision.status === 'matched' && decision.matchedOrderId && decision.paymentValidated) {
        store.updateMirroredOrder(decision.matchedOrderId, {
          status: 'confirmed',
          codeValidated: true,
          surplusAmount: decision.surplusAmount,
        });
      } else if (decision.status === 'manual_review' && decision.candidateOrderIds.length > 0) {
        for (const candidateId of decision.candidateOrderIds) {
          const candidate = store.getMirroredOrders().find((o) => o.id === candidateId);
          if (candidate && candidate.status === 'pending_payment') {
            store.updateMirroredOrder(candidateId, { status: 'needs_review' });
          }
        }
      }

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
   * Registers a newly created client order in the server durable mirror with an
   * authoritative server-computed 20-minute expiration window.
   * Never accepts client-supplied status or expiry overrides.
   */
  app.post(
    '/api/orders/register',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      if (!req.authUser) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      if (isRateLimited(`reg_order_${req.authUser.uid}`, 15)) {
        res.status(429).json({ error: 'Trop de demandes de commande. Veuillez patienter.' });
        return;
      }
      const parsed = RegisterOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Données de commande invalides.' });
        return;
      }
      const data = parsed.data;
      if (data.currency === 'USD' && (!data.payerName || data.payerName.trim().length < 2)) {
        res.status(400).json({
          error: 'Le nom exact du titulaire Mobile Money est obligatoire en USD.',
        });
        return;
      }
      if (Math.abs(data.amountDue - (data.subtotal - data.creditApplied)) > 0.01) {
        res.status(400).json({ error: 'Incohérence dans le montant net à payer.' });
        return;
      }
      for (const item of data.items) {
        if (!getCanonicalBook(item.bookId)) {
          res.status(400).json({ error: 'Livre inconnu dans le catalogue officiel.' });
          return;
        }
      }

      const nowMs = Date.now();
      const expiresAtMs = nowMs + DEFAULT_PUBLIC_CONFIG.paymentWindowMinutes * 60 * 1000;
      const order: MirroredOrder = {
        id: data.id,
        userId: req.authUser.uid,
        userEmail: req.authUser.email || 'client@librairiekoeur.cd',
        userName: normalizeName(req.authUser.name || 'Client').slice(0, 120),
        currency: data.currency,
        subtotal: data.subtotal,
        creditApplied: data.creditApplied,
        amountDue: data.amountDue,
        payerPhone: data.payerPhone,
        ...(data.currency === 'USD' && data.payerName
          ? { payerName: normalizeName(data.payerName) }
          : {}),
        status: 'pending_payment',
        expiresAtMs,
        items: data.items,
        surplusAmount: 0,
        surplusChoice: 'none',
        refundStatus: 'none',
        netRefundAmount: 0,
        codeValidated: false,
        createdAtIso: new Date(nowMs).toISOString(),
      };

      const saved = store.upsertMirroredOrder(order);
      res.status(201).json({
        ok: true,
        orderId: saved.id,
        status: saved.status,
        expiresAtMs: saved.expiresAtMs,
      });
    },
  );

  /**
   * Returns authoritative server-reconciled status snapshots for the authenticated user's own orders ONLY.
   */
  app.get(
    '/api/orders/my-statuses',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      if (!req.authUser) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      store.expireOverdueMirroredOrders();
      const mine = store
        .getMirroredOrders()
        .filter((o) => o.userId === req.authUser!.uid)
        .map((o) => ({
          id: o.id,
          status: o.status,
          expiresAtMs: o.expiresAtMs,
          surplusAmount: o.surplusAmount ?? 0,
          codeValidated: Boolean(o.codeValidated),
        }));
      res.json({ orders: mine });
    },
  );

  /**
   * Client SMS dispatch is permanently retired in favor of the in-app payment authorization screen.
   */
  app.post(
    '/api/macrodroid/dispatch-client-sms',
    requireFirebaseAuth,
    (_req: AuthenticatedRequest, res: Response) => {
      res.status(410).json({
        disabled: true,
        error:
          'L’envoi de SMS aux clients est désactivé. Utilisez l’écran d’autorisation de paiement intégré dans Librairie Kœur.',
      });
    },
  );

  /**
   * Phone-side callback from MacroDroid (Macro 2: "Librairie Kœur - Rapport quotidien")
   * for ONE individual SMS task identified by messageId.
   * Aggregates all task confirmations before marking the parent report as "sms_sent".
   * Note: "message_sent" confirms MacroDroid executed the SMS send action, NOT carrier delivery.
   */
  app.post(
    '/api/macrodroid/report-status',
    (req: Request, res: Response, next) => {
      if (isRateLimited(`report_status_ip_${getClientIpKey(req)}`, 60)) {
        res.status(429).json({ error: 'Trop de requêtes de statut rapport.' });
        return;
      }
      next();
    },
    requireMacrodroidSecret,
    (req: Request, res: Response) => {
      const parsed = MacrodroidReportStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            'Charge utile callback invalide (jobId, reportDate, messageId, messageIndex, totalMessages, status requis).',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }
      const { jobId, reportDate, messageId, messageIndex, totalMessages, status, error } =
        parsed.data;

      if (messageIndex > totalMessages) {
        res.status(400).json({ error: 'Incohérence : messageIndex dépasse totalMessages.' });
        return;
      }

      const task = store.getDailyReportTaskById(messageId);
      if (!task) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_phone',
          action: 'daily_report_unknown_message',
          note: `Callback rejeté : messageId inconnu (${sanitizeResponsePreview(messageId, 80)}).`,
        });
        res.status(404).json({ error: 'Tâche SMS (messageId) inconnue.' });
        return;
      }

      if (task.jobId !== jobId) {
        store.appendAuditLog({
          id: `aud_${crypto.randomBytes(5).toString('hex')}`,
          at: new Date().toISOString(),
          actor: 'macrodroid_phone',
          action: 'daily_report_inconsistent_job',
          note: `Callback rejeté : jobId incohérent pour messageId ${task.messageId}.`,
        });
        res.status(400).json({ error: 'Incohérence : jobId ne correspond pas à messageId.' });
        return;
      }

      if (task.reportDate !== reportDate) {
        res.status(400).json({ error: 'Incohérence : reportDate ne correspond pas à messageId.' });
        return;
      }

      if (task.messageIndex !== messageIndex || task.totalMessages !== totalMessages) {
        res.status(400).json({
          error: 'Incohérence : messageIndex ou totalMessages ne correspond pas à la tâche enregistrée.',
        });
        return;
      }

      // Idempotence and anti-downgrade protection: never double-count or downgrade message_sent
      if (task.status === 'message_sent') {
        const aggExisting = aggregateDailyReportJobStatus(store, task.jobId);
        res.json({
          ok: true,
          duplicate: status === 'message_sent',
          ignoredDowngrade: status === 'failed',
          jobId: task.jobId,
          reportDate: task.reportDate,
          messageId: task.messageId,
          messageIndex: task.messageIndex,
          totalMessages: task.totalMessages,
          status: task.status,
          reportStatus: aggExisting?.status ?? 'sms_sent',
          sentTasksCount: aggExisting?.sentCount ?? 0,
          totalTasksCount: aggExisting?.totalTasks ?? 0,
          failedTasksCount: aggExisting?.failedCount ?? 0,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const sanitizedError = error ? sanitizeResponsePreview(error, 200) : undefined;
      if (status === 'message_sent') {
        store.updateDailyReportTask(task.messageId, {
          status: 'message_sent',
          confirmedAt: nowIso,
          lastError: undefined,
          nextRetryAtMs: undefined,
          updatedAt: nowIso,
        });
      } else {
        const nextAttempts = Math.max(1, task.attempts || 1);
        store.updateDailyReportTask(task.messageId, {
          status: 'failed',
          lastError: sanitizedError || 'Échec d’exécution SMS signalé par MacroDroid.',
          nextRetryAtMs: Date.now() + computeDailyReportBackoffMs(nextAttempts),
          updatedAt: nowIso,
        });
      }

      const agg = aggregateDailyReportJobStatus(store, task.jobId);
      store.appendAuditLog({
        id: `aud_${crypto.randomBytes(5).toString('hex')}`,
        at: nowIso,
        actor: 'macrodroid_phone',
        action: 'daily_report_message_callback',
        note: `Rapport ${task.reportDate} (${task.jobId}) msg ${task.messageIndex}/${task.totalMessages} (${task.messageId}) -> ${status} | agrégat=${agg?.status ?? 'inconnu'} (${agg?.sentCount ?? 0}/${agg?.totalTasks ?? 0})${sanitizedError ? ` | ${sanitizedError}` : ''}`,
      });

      res.json({
        ok: true,
        duplicate: false,
        jobId: task.jobId,
        reportDate: task.reportDate,
        messageId: task.messageId,
        messageIndex: task.messageIndex,
        totalMessages: task.totalMessages,
        status,
        reportStatus: agg?.status ?? 'webhook_dispatched',
        sentTasksCount: agg?.sentCount ?? 0,
        totalTasksCount: agg?.totalTasks ?? 0,
        failedTasksCount: agg?.failedCount ?? 0,
        note: 'message_sent confirme l’action d’envoi dans MacroDroid, pas la livraison opérateur.',
      });
    },
  );

  /**
   * Dispatches daily 18:00 Africa/Lubumbashi report as INDIVIDUAL SMS tasks to Macro 2.
   * One webhook call = one single SMS (strict 7-field JSON payload with leading-0 phone string).
   * Preserves per-recipient sequence order with a 2-second pause between triggers.
   * A report is marked "sms_sent" ONLY after every task confirms "message_sent" via callback.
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
          error: `Le rapport du ${reportDate} a déjà été confirmé envoyé aux administrateurs.`,
        });
        return;
      }

      const { validPhones, invalidPhones } = normalizeAdminPhonesList(cfg.adminPhones);
      if (invalidPhones.length > 0) {
        res.status(400).json({
          status: 'failed',
          error: 'Un ou plusieurs numéros administrateurs sont invalides (10 chiffres avec zéro initial requis).',
        });
        return;
      }

      const built = buildDailyReport({
        reportDate,
        confirmations: store.getAllConfirmations(),
        orders: store.getMirroredOrders(),
        adminPhones: validPhones,
      });

      const jobId = `rpt_${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const maskedAdmins = validPhones.map((p) => maskPhoneForLogs(p));

      const tasks = buildDailyReportSmsTasks({
        jobId,
        reportDate,
        adminPhones: validPhones,
        smsText: built.smsText,
        smsParts: built.smsParts,
        nowIso,
      });

      const baseDiagnostics = {
        maskedPhone: maskedAdmins.join(', ') || 'AUCUN',
        hasPhone: validPhones.length > 0,
        hasSmsText: built.smsText.length > 0,
        smsTextLength: built.smsText.length,
        adminPhonesCount: validPhones.length,
        maskedAdminPhones: maskedAdmins,
        hasSmsParts: built.smsParts.length > 0,
        smsPartsCount: built.smsParts.length,
        totalTasksCount: tasks.length,
        dispatchedTasksCount: 0,
        sentTasksCount: 0,
        failedTasksCount: 0,
      };

      const job: OutboundSmsJob = {
        id: jobId,
        target: 'daily_report',
        eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        recipientPhones: validPhones,
        payload: {
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          jobId,
          reportDate,
          smsText: built.smsText,
          smsParts: built.smsParts,
          metrics: built.metrics,
          timezone: 'Africa/Lubumbashi',
          generatedAt: nowIso,
        },
        status: 'queued',
        attempts: 0,
        diagnostics: baseDiagnostics,
        reportDate,
        smsPartsCount: built.smsParts.length,
        totalTasksCount: tasks.length,
        dispatchedTasksCount: 0,
        sentTasksCount: 0,
        failedTasksCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      if (validPhones.length === 0) {
        job.status = 'failed';
        job.lastError = 'Aucun numéro administrateur configuré (ADMIN_PHONE_1 requis).';
        store.addOutboundJob(job);
        store.saveDailyReport(
          {
            reportDate,
            jobId,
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
            totalTasksCount: 0,
            sentTasksCount: 0,
            failedTasksCount: 0,
            createdAt: nowIso,
          },
          false,
        );
        res.status(400).json({
          status: 'failed',
          jobId: job.id,
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          adminPhonesCount: 0,
          smsPartsCount: built.smsParts.length,
          totalTasksCount: 0,
          error: job.lastError,
        });
        return;
      }

      // Persist parent job and ALL individual SMS tasks BEFORE calling MacroDroid
      store.addOutboundJob(job);
      store.addDailyReportTasks(tasks);
      store.saveDailyReport(
        {
          reportDate,
          jobId,
          totalOrders: built.metrics.paidOrdersCount,
          totalBooksSold: built.metrics.totalBooksSold,
          salesCdf: built.metrics.totalCdfReceived,
          salesUsd: built.metrics.totalUsdReceived,
          receivedCdf: built.metrics.totalCdfReceived,
          receivedUsd: built.metrics.totalUsdReceived,
          smsText: built.smsText,
          smsParts: built.smsParts,
          adminPhones: validPhones,
          dispatchStatus: 'queued',
          totalTasksCount: tasks.length,
          sentTasksCount: 0,
          failedTasksCount: 0,
          createdAt: nowIso,
        },
        false,
      );

      if (!cfg.macrodroidWebhookDailyReportUrl) {
        res.status(202).json({
          status: 'queued',
          jobId: job.id,
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          adminPhonesCount: validPhones.length,
          smsPartsCount: built.smsParts.length,
          totalTasksCount: tasks.length,
          diagnostics: baseDiagnostics,
          message:
            'Rapport généré en tâches SMS individuelles et mis en file d’attente (URL webhook rapport à configurer).',
        });
        return;
      }

      const dispatchSummary = await dispatchDailyReportTasksSequentially({
        tasks,
        webhookUrl: cfg.macrodroidWebhookDailyReportUrl,
        secret: cfg.macrodroidWebhookSecret,
        store,
        dispatchFn: dispatchWebhookWithRetry,
        pauseMs: DAILY_REPORT_SMS_PAUSE_MS,
        respectBackoff: false,
        maxAttemptsPerCall: 2,
      });
      const agg = dispatchSummary.aggregatedByJob[jobId];
      const finalStatus = agg?.status ?? 'queued';
      const updatedJob = store.getAllOutboundJobs().find((j) => j.id === jobId);

      console.info(
        `[MacroDroid Rapport] ${finalStatus} job=${job.id} date=${reportDate} admins=${validPhones.length} tasks=${tasks.length} dispatched=${dispatchSummary.succeeded} failed=${dispatchSummary.failed}`,
      );

      res.status(dispatchSummary.failed === 0 ? 200 : 202).json({
        status: finalStatus,
        jobId: job.id,
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        adminPhonesCount: validPhones.length,
        smsPartsCount: built.smsParts.length,
        totalTasksCount: tasks.length,
        dispatchedTasksCount: dispatchSummary.succeeded,
        sentTasksCount: agg?.sentCount ?? 0,
        failedTasksCount: dispatchSummary.failed,
        diagnostics: updatedJob?.diagnostics ?? baseDiagnostics,
        message:
          dispatchSummary.failed === 0
            ? `${dispatchSummary.succeeded} SMS individuel(s) transmis à MacroDroid (en attente des confirmations message_sent).`
            : `${dispatchSummary.succeeded}/${tasks.length} SMS transmis ; ${dispatchSummary.failed} tâche(s) conservée(s) en file pour reprise.`,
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
      store.expireOverdueMirroredOrders();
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
          const reportTasks = isDailyReport ? store.getDailyReportTasksByJobId(job.id) : [];
          const totalTasksCount = isDailyReport ? (reportTasks.length || job.totalTasksCount || 0) : undefined;
          const dispatchedTasksCount = isDailyReport
            ? reportTasks.filter((t) => t.status === 'webhook_dispatched').length
            : undefined;
          const sentTasksCount = isDailyReport
            ? reportTasks.filter((t) => t.status === 'message_sent').length
            : undefined;
          const failedTasksCount = isDailyReport
            ? reportTasks.filter((t) => t.status === 'failed').length
            : undefined;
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
                    totalTasksCount,
                    dispatchedTasksCount,
                    sentTasksCount,
                    failedTasksCount,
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
            ...(isDailyReport
              ? {
                  totalTasksCount,
                  dispatchedTasksCount,
                  sentTasksCount,
                  failedTasksCount,
                  tasks: reportTasks.map((t) => ({
                    messageId: t.messageId,
                    jobId: t.jobId,
                    reportDate: t.reportDate,
                    maskedPhone: maskPhoneForLogs(t.phone),
                    messageIndex: t.messageIndex,
                    totalMessages: t.totalMessages,
                    smsLength: t.smsText.length,
                    status: t.status,
                    attempts: t.attempts,
                    httpStatus: t.httpStatus,
                    lastError: t.lastError,
                    dispatchedAt: t.dispatchedAt,
                    confirmedAt: t.confirmedAt,
                    updatedAt: t.updatedAt,
                  })),
                }
              : {}),
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
          };
        }),
        dailyReports: store.getDailyReports(30).map((r) => ({
          reportDate: r.reportDate,
          jobId: r.jobId,
          totalOrders: r.totalOrders,
          totalBooksSold: r.totalBooksSold,
          salesCdf: r.salesCdf,
          salesUsd: r.salesUsd,
          receivedCdf: r.receivedCdf,
          receivedUsd: r.receivedUsd,
          smsPartsCount: r.smsParts.length,
          totalTasksCount: r.totalTasksCount,
          sentTasksCount: r.sentTasksCount,
          failedTasksCount: r.failedTasksCount,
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

        // Client SMS sending is retired; only retry daily_report jobs.
        if (job.target === 'clients') continue;

        if (job.target === 'daily_report') {
          // Macro 2: retry ONLY pending/failed individual SMS tasks in sequence (never re-sends finished ones)
          const pendingTasks = store
            .getDailyReportTasksByJobId(job.id)
            .filter((t) => t.status === 'queued' || t.status === 'failed');
          if (pendingTasks.length === 0) continue;
          const retryRes = await dispatchDailyReportTasksSequentially({
            tasks: pendingTasks,
            webhookUrl: url,
            secret: cfg.macrodroidWebhookSecret,
            store,
            dispatchFn: dispatchWebhookWithRetry,
            pauseMs: DAILY_REPORT_SMS_PAUSE_MS,
            respectBackoff: false,
            maxAttemptsPerCall: 2,
          });
          retried += retryRes.dispatched;
          succeeded += retryRes.succeeded;
          continue;
        }

        const retryPayload: Record<string, unknown> = job.payload;

        retried++;
        const resCall = await dispatchWebhookWithRetry(
          url,
          retryPayload,
          cfg.macrodroidWebhookSecret,
          2,
        );
        const nextStatus = resCall.ok ? 'webhook_dispatched' : 'failed';
        store.updateOutboundJob(job.id, {
          payload: retryPayload,
          attempts: job.attempts + resCall.attempts,
          status: nextStatus,
          lastError: resCall.error,
          diagnostics: {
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
          },
          updatedAt: new Date().toISOString(),
        });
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

      const isAdminCaller = hasValidAdminSession(req, adminSessions);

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
  let schedulerBusy = false;
  let lastQueuedLogDate = '';

  setInterval(async () => {
    if (schedulerBusy) return;
    schedulerBusy = true;
    try {
      store.expireOverdueMirroredOrders();
      const cfg = getServerConfig();

      // 1) Automatically recover pending/failed individual Macro 2 SMS tasks whose backoff elapsed
      if (cfg.macrodroidWebhookDailyReportUrl) {
        const nowMs = Date.now();
        const dueTasks = store
          .getPendingDailyReportTasks()
          .filter((t) => !t.nextRetryAtMs || nowMs >= t.nextRetryAtMs);
        if (dueTasks.length > 0) {
          await dispatchDailyReportTasksSequentially({
            tasks: dueTasks,
            webhookUrl: cfg.macrodroidWebhookDailyReportUrl,
            secret: cfg.macrodroidWebhookSecret,
            store,
            dispatchFn: dispatchWebhookWithRetry,
            pauseMs: DAILY_REPORT_SMS_PAUSE_MS,
            respectBackoff: true,
            maxAttemptsPerCall: 2,
            nowMs,
          });
        }
      }

      // 2) Create & dispatch today's 18:00 Africa/Lubumbashi report batch ONCE per day
      const lub = getLubumbashiNow();
      if (lub.time < '18:00') return;
      if (store.getLastScheduledDailyReportDate() === lub.date) return;
      if (store.hasReportBeenSent(lub.date)) {
        store.setLastScheduledDailyReportDate(lub.date);
        return;
      }

      const existingTodayJob = store
        .getAllOutboundJobs()
        .find((j) => j.target === 'daily_report' && j.reportDate === lub.date);
      if (existingTodayJob) {
        // Avoid duplicating today's tasks while waiting for callbacks or retrying failed tasks
        store.setLastScheduledDailyReportDate(lub.date);
        return;
      }

      const { validPhones } = normalizeAdminPhonesList(cfg.adminPhones);
      if (!cfg.macrodroidWebhookDailyReportUrl || validPhones.length === 0) {
        if (lastQueuedLogDate !== lub.date) {
          lastQueuedLogDate = lub.date;
          const built = buildDailyReport({
            reportDate: lub.date,
            confirmations: store.getAllConfirmations(),
            orders: store.getMirroredOrders(),
            adminPhones: validPhones,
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
              adminPhones: validPhones,
              dispatchStatus: validPhones.length === 0 ? 'failed' : 'queued',
              createdAt: new Date().toISOString(),
            },
            false,
          );
        }
        return;
      }

      const built = buildDailyReport({
        reportDate: lub.date,
        confirmations: store.getAllConfirmations(),
        orders: store.getMirroredOrders(),
        adminPhones: validPhones,
      });

      const jobId = `sched_${crypto.randomBytes(5).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const tasks = buildDailyReportSmsTasks({
        jobId,
        reportDate: lub.date,
        adminPhones: validPhones,
        smsText: built.smsText,
        smsParts: built.smsParts,
        nowIso,
      });
      const maskedAdmins = validPhones.map((p) => maskPhoneForLogs(p));

      const job: OutboundSmsJob = {
        id: jobId,
        target: 'daily_report',
        eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        recipientPhones: validPhones,
        payload: {
          event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
          jobId,
          reportDate: lub.date,
          smsText: built.smsText,
          smsParts: built.smsParts,
          metrics: built.metrics,
          timezone: 'Africa/Lubumbashi',
          generatedAt: nowIso,
        },
        status: 'queued',
        attempts: 0,
        diagnostics: {
          maskedPhone: maskedAdmins.join(', '),
          hasPhone: true,
          hasSmsText: built.smsText.length > 0,
          smsTextLength: built.smsText.length,
          adminPhonesCount: validPhones.length,
          maskedAdminPhones: maskedAdmins,
          hasSmsParts: built.smsParts.length > 0,
          smsPartsCount: built.smsParts.length,
          totalTasksCount: tasks.length,
          dispatchedTasksCount: 0,
          sentTasksCount: 0,
          failedTasksCount: 0,
        },
        reportDate: lub.date,
        smsPartsCount: built.smsParts.length,
        totalTasksCount: tasks.length,
        dispatchedTasksCount: 0,
        sentTasksCount: 0,
        failedTasksCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.addOutboundJob(job);
      store.addDailyReportTasks(tasks);
      store.saveDailyReport(
        {
          reportDate: lub.date,
          jobId,
          totalOrders: built.metrics.paidOrdersCount,
          totalBooksSold: built.metrics.totalBooksSold,
          salesCdf: built.metrics.totalCdfReceived,
          salesUsd: built.metrics.totalUsdReceived,
          receivedCdf: built.metrics.totalCdfReceived,
          receivedUsd: built.metrics.totalUsdReceived,
          smsText: built.smsText,
          smsParts: built.smsParts,
          adminPhones: validPhones,
          dispatchStatus: 'queued',
          totalTasksCount: tasks.length,
          sentTasksCount: 0,
          failedTasksCount: 0,
          createdAt: nowIso,
        },
        false,
      );
      store.setLastScheduledDailyReportDate(lub.date);

      const summary = await dispatchDailyReportTasksSequentially({
        tasks,
        webhookUrl: cfg.macrodroidWebhookDailyReportUrl,
        secret: cfg.macrodroidWebhookSecret,
        store,
        dispatchFn: dispatchWebhookWithRetry,
        pauseMs: DAILY_REPORT_SMS_PAUSE_MS,
        respectBackoff: false,
        maxAttemptsPerCall: 2,
      });
      const agg = summary.aggregatedByJob[jobId];
      console.info(
        `[MacroDroid Rapport 18h] ${agg?.status ?? 'queued'} job=${jobId} date=${lub.date} admins=${validPhones.length} tasks=${tasks.length} dispatched=${summary.succeeded} failed=${summary.failed}`,
      );
    } finally {
      schedulerBusy = false;
    }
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
