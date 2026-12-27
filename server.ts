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
import { buildDailyReport, getLubumbashiNow } from './server/dailyReport';
import {
  createDownloadTicket,
  generatePersonalizedPdf,
  verifyDownloadTicket,
} from './server/pdfGenerator';
import { reconcileConfirmation } from './server/reconciliation';
import {
  normalizeDrcPhone,
  normalizeName,
  parseMobileMoneySms,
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
async function dispatchWebhookWithRetry(
  url: string,
  payload: Record<string, unknown>,
  secret: string,
  maxAttempts = 3,
): Promise<{ ok: boolean; attempts: number; error?: string }> {
  const safety = isSafeWebhookUrl(url);
  if (!safety.ok) {
    return { ok: false, attempts: 0, error: safety.reason };
  }

  let lastError = 'Erreur réseau';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (secret) {
        headers['x-macrodroid-secret'] = secret;
      }
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (response.ok) {
        return { ok: true, attempts: attempt };
      }
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Erreur de connexion';
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return { ok: false, attempts: maxAttempts, error: lastError };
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

const DailyReportSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summaryText: z.string().min(5).max(8000).optional(),
  forceResend: z.boolean().optional().default(false),
  metrics: z.record(z.string(), z.unknown()).optional(),
});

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
      const rawAmount =
        typeof input.amountReceived === 'number'
          ? input.amountReceived
          : Number(String(input.amountReceived).replace(/\s/g, '').replace(',', '.'));

      const cleanRef = input.transactionRef.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();

      if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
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
      const senderCheck = verifySmsSender(
        input.senderNumber,
        DEFAULT_PUBLIC_CONFIG.trustedSmsSenders,
      );

      const normalizedPhone = input.payerPhone
        ? normalizeDrcPhone(input.payerPhone)
        : smsParsed.payerPhone;

      const rawName = (input.payerName || smsParsed.payerName || '').trim();
      const normalizedPayerName = rawName ? normalizeName(rawName) : '';

      const receivedAtIso = input.receivedAt || new Date().toISOString();
      const parsedReceivedMs = new Date(receivedAtIso).getTime();
      const receivedAtMs = Number.isFinite(parsedReceivedMs) ? parsedReceivedMs : Date.now();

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
        note: `${record.decisionReason} (senderVerified=${record.senderVerified})`,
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
      });
    },
  );

  /**
   * Dispatches MacroDroid client SMS webhook (payment instructions or 6-digit validation code).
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
        res.status(400).json({ error: 'Données SMS invalides.' });
        return;
      }

      const { eventType, orderId, recipientPhone, currency, amountDue, message, metadata } =
        parsed.data;
      const cfg = getServerConfig();

      // Only verified admins can dispatch validation_code_sms
      let finalMessage = '';
      if (eventType === 'validation_code_sms') {
        const email = req.authUser?.email?.toLowerCase() || '';
        if (!req.authUser?.emailVerified || !ADMIN_ALLOWLIST_EMAILS.includes(email)) {
          res.status(403).json({ error: 'Seule l’administration peut envoyer un code de validation.' });
          return;
        }
        if (!message) {
          res.status(400).json({ error: 'Message de validation requis.' });
          return;
        }
        finalMessage = message;
      } else {
        // Prevent SMS relay abuse: NEVER forward arbitrary client-supplied SMS text.
        // Deduplicate payment instructions SMS per orderId within recent outbound jobs.
        const alreadySentForOrder = store
          .getOutboundJobs(200)
          .some(
            (j) =>
              j.eventType === 'payment_instructions_sms' &&
              j.payload?.orderId === orderId &&
              Date.now() - new Date(j.createdAt).getTime() < 60 * 60 * 1000,
          );
        if (alreadySentForOrder) {
          res.status(200).json({
            status: 'queued',
            duplicateIgnored: true,
            message: 'Instructions SMS déjà programmées pour cette commande.',
          });
          return;
        }

        const safeCurrency = currency || 'CDF';
        const mirrored = store.getMirroredOrders().find((o) => o.id === orderId);
        const authoritativeAmount = mirrored?.amountDue ?? amountDue;
        const authoritativeCurrency = mirrored?.currency ?? safeCurrency;
        if (!authoritativeAmount || authoritativeAmount <= 0) {
          res.status(400).json({ error: 'Montant de commande manquant ou invalide.' });
          return;
        }
        finalMessage = `Librairie Koeur — Commande ${orderId}. Montant exact : ${formatServerMoney(authoritativeAmount, authoritativeCurrency)}. Envoyez au ${DEFAULT_PUBLIC_CONFIG.beneficiaryPhone} (${DEFAULT_PUBLIC_CONFIG.beneficiaryName}) sous ${DEFAULT_PUBLIC_CONFIG.paymentWindowMinutes} min.`;
      }

      const payload: Record<string, unknown> = {
        event: eventType,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.clientsEvents,
        orderId,
        recipientPhone,
        message: finalMessage,
        metadata: eventType === 'validation_code_sms' ? metadata || {} : {},
        sentAt: new Date().toISOString(),
      };

      const job: OutboundSmsJob = {
        id: `job_${crypto.randomBytes(6).toString('hex')}`,
        target: 'clients',
        eventType,
        recipientPhones: [recipientPhone],
        payload,
        status: 'queued',
        attempts: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (!cfg.macrodroidWebhookClientsUrl) {
        job.lastError = 'MACRODROID_WEBHOOK_CLIENTS_URL non configurée (mis en file d’attente).';
        store.addOutboundJob(job);
        res.status(202).json({
          status: 'queued',
          jobId: job.id,
          message: 'SMS mis en file d’attente (URL MacroDroid clients à configurer).',
        });
        return;
      }

      const result = await dispatchWebhookWithRetry(
        cfg.macrodroidWebhookClientsUrl,
        payload,
        cfg.macrodroidWebhookSecret,
      );
      job.attempts = result.attempts;
      job.status = result.ok ? 'sent' : 'failed';
      job.lastError = result.error;
      job.updatedAt = new Date().toISOString();
      store.addOutboundJob(job);

      res.status(result.ok ? 200 : 202).json({
        status: job.status,
        jobId: job.id,
        attempts: job.attempts,
        message: result.ok
          ? 'SMS transmis à MacroDroid.'
          : 'Échec temporaire : SMS conservé dans la file de réessai.',
      });
    },
  );

  /**
   * Dispatches daily 18:00 Africa/Lubumbashi report webhook to BOTH admin phones.
   * Uses official event contract: "librairie_koeur_rapport".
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

      const finalSmsText = parsed.data.summaryText
        ? `${parsed.data.summaryText}\n\n${built.smsText}`
        : built.smsText;

      const payload: Record<string, unknown> = {
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
        reportDate,
        adminPhones: cfg.adminPhones,
        smsText: parsed.data.summaryText ? finalSmsText : built.smsText,
        smsParts: built.smsParts,
        metrics: {
          ...built.metrics,
          ...(parsed.data.metrics || {}),
        },
        timezone: 'Africa/Lubumbashi',
        generatedAt: new Date().toISOString(),
      };

      const job: OutboundSmsJob = {
        id: `rpt_${crypto.randomBytes(6).toString('hex')}`,
        target: 'daily_report',
        eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        recipientPhones: cfg.adminPhones,
        payload,
        status: 'queued',
        attempts: 0,
        reportDate,
        smsPartsCount: built.smsParts.length,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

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
            smsText: String(payload.smsText),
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
      job.status = result.ok ? 'sent' : 'failed';
      job.lastError = result.error;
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
          smsText: String(payload.smsText),
          smsParts: built.smsParts,
          adminPhones: cfg.adminPhones,
          dispatchStatus: job.status,
          createdAt: new Date().toISOString(),
        },
        result.ok,
      );

      res.status(result.ok ? 200 : 202).json({
        status: job.status,
        jobId: job.id,
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        adminPhonesCount: cfg.adminPhones.length,
        smsPartsCount: built.smsParts.length,
        attempts: job.attempts,
        message: result.ok
          ? 'Rapport quotidien transmis aux administrateurs via MacroDroid.'
          : 'Rapport conservé en file d’attente pour nouvelle tentative.',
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
        outboundJobs: store.getOutboundJobs(100),
        dailyReports: store.getDailyReports(30),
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
        if (job.status === 'sent') continue;
        const url =
          job.target === 'clients'
            ? cfg.macrodroidWebhookClientsUrl
            : cfg.macrodroidWebhookDailyReportUrl;
        if (!url) continue;
        retried++;
        const resCall = await dispatchWebhookWithRetry(
          url,
          job.payload,
          cfg.macrodroidWebhookSecret,
          2,
        );
        store.updateOutboundJob(job.id, {
          attempts: job.attempts + resCall.attempts,
          status: resCall.ok ? 'sent' : 'failed',
          lastError: resCall.error,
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
  setInterval(async () => {
    const lub = getLubumbashiNow();
    if (lub.time === '18:00' && store.getLastScheduledDailyReportDate() !== lub.date) {
      store.setLastScheduledDailyReportDate(lub.date);
      const cfg = getServerConfig();
      const built = buildDailyReport({
        reportDate: lub.date,
        confirmations: store.getAllConfirmations(),
        orders: store.getMirroredOrders(),
        adminPhones: cfg.adminPhones,
      });

      const payload: Record<string, unknown> = {
        event: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
        reportDate: lub.date,
        adminPhones: cfg.adminPhones,
        smsText: built.smsText,
        smsParts: built.smsParts,
        metrics: built.metrics,
        timezone: 'Africa/Lubumbashi',
        generatedAt: new Date().toISOString(),
      };

      const job: OutboundSmsJob = {
        id: `sched_${crypto.randomBytes(5).toString('hex')}`,
        target: 'daily_report',
        eventType: DEFAULT_PUBLIC_CONFIG.dailyReportWebhookEvent,
        recipientPhones: cfg.adminPhones,
        payload,
        status: 'queued',
        attempts: 0,
        reportDate: lub.date,
        smsPartsCount: built.smsParts.length,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (cfg.macrodroidWebhookDailyReportUrl && !store.hasReportBeenSent(lub.date)) {
        const resCall = await dispatchWebhookWithRetry(
          cfg.macrodroidWebhookDailyReportUrl,
          payload,
          cfg.macrodroidWebhookSecret,
          3,
        );
        job.attempts = resCall.attempts;
        job.status = resCall.ok ? 'sent' : 'failed';
        job.lastError = resCall.error;
        job.updatedAt = new Date().toISOString();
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
            dispatchStatus: job.status,
            createdAt: new Date().toISOString(),
          },
          resCall.ok,
        );
      } else {
        job.lastError = cfg.macrodroidWebhookDailyReportUrl
          ? 'Rapport déjà envoyé pour cette date.'
          : 'MACRODROID_WEBHOOK_DAILY_REPORT_URL non configurée.';
      }
      store.addOutboundJob(job);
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
