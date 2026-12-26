import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  AuthenticatedRequest,
  requireAdminAuth,
  requireFirebaseAuth,
  requireMacrodroidSecret,
} from './server/auth';
import {
  DEFAULT_PUBLIC_CONFIG,
  getServerConfig,
  isSafeWebhookUrl,
} from './server/config';
import {
  createDownloadTicket,
  generatePersonalizedPdf,
  verifyDownloadTicket,
} from './server/pdfGenerator';
import { normalizeDrcPhone, parseMobileMoneySms } from './server/smsParser';

dotenv.config();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '512kb' }));

// --- In-memory operational queues & logs (mirrored to Firestore by admin console when connected) ---
interface InboundConfirmationRecord {
  id: string;
  payerName: string;
  payerPhone: string | null;
  amountReceived: number;
  currency: 'USD' | 'CDF';
  transactionRef: string;
  receivedAt: string;
  rawSms: string;
  formatDetected: string;
  acknowledged: boolean;
  ingestedAt: string;
}

interface OutboundSmsJob {
  id: string;
  target: 'clients' | 'daily_report';
  eventType: string;
  recipientPhones: string[];
  payload: Record<string, unknown>;
  status: 'sent' | 'queued' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

const processedTransactionRefs = new Set<string>();
const inboundConfirmations: InboundConfirmationRecord[] = [];
const outboundJobs: OutboundSmsJob[] = [];
let lastScheduledDailyReportDate = '';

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

function getLubumbashiTime() {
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
    date: dateFmt.format(now), // YYYY-MM-DD
    time: hourFmt.format(now), // HH:mm
  };
}

// --- Validation Schemas ---
const MacrodroidConfirmSchema = z.object({
  payerName: z.string().max(160).optional().default(''),
  payerPhone: z.string().max(25).optional().nullable(),
  amountReceived: z.union([z.number().positive(), z.string().min(1)]),
  currency: z.enum(['USD', 'CDF']),
  transactionRef: z.string().min(3).max(100),
  receivedAt: z.string().max(80).optional(),
  rawSms: z.string().min(3).max(1200),
});

const DispatchClientSmsSchema = z.object({
  eventType: z.enum(['payment_instructions_sms', 'validation_code_sms']),
  orderId: z.string().min(1).max(128),
  recipientPhone: z.string().regex(/^0[0-9]{9}$/),
  message: z.string().min(5).max(800),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const DailyReportSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summaryText: z.string().min(5).max(4000),
  metrics: z.record(z.string(), z.unknown()).optional(),
});

const DownloadTicketSchema = z.object({
  orderId: z.string().min(1).max(128),
  bookId: z.string().min(1).max(128),
  title: z.string().min(1).max(180),
  author: z.string().min(1).max(140),
  publisher: z.string().max(140).optional().default('Librairie Kœur'),
  year: z.number().int().min(1900).max(2100).optional().default(2026),
  synopsis: z.string().max(2500).optional().default(''),
  excerpt: z.string().max(2500).optional().default(''),
});

// --- Routes ---

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', app: 'Librairie Kœur', timezone: 'Africa/Lubumbashi' });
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
 * Exact MacroDroid confirmation webhook endpoint specified in Section 7:
 * POST /api/macrodroid/confirm
 * Protected by shared secret header "x-macrodroid-secret".
 */
app.post(
  '/api/macrodroid/confirm',
  requireMacrodroidSecret,
  (req: Request, res: Response) => {
    const parsedBody = MacrodroidConfirmSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({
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

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      res.status(400).json({ error: 'Montant reçu invalide.' });
      return;
    }

    const cleanRef = input.transactionRef.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (processedTransactionRefs.has(cleanRef)) {
      res.status(409).json({
        status: 'duplicate',
        error: 'Cette référence de transaction a déjà été enregistrée.',
        transactionRef: cleanRef,
      });
      return;
    }

    const smsParsed = parseMobileMoneySms(input.rawSms);
    const normalizedPhone = input.payerPhone
      ? normalizeDrcPhone(input.payerPhone)
      : smsParsed.payerPhone;

    const record: InboundConfirmationRecord = {
      id: `cnf_${crypto.randomBytes(6).toString('hex')}`,
      payerName: (input.payerName || smsParsed.payerName || '').trim(),
      payerPhone: normalizedPhone,
      amountReceived: rawAmount,
      currency: input.currency,
      transactionRef: cleanRef,
      receivedAt: input.receivedAt || new Date().toISOString(),
      rawSms: input.rawSms.trim(),
      formatDetected: smsParsed.formatDetected,
      acknowledged: false,
      ingestedAt: new Date().toISOString(),
    };

    processedTransactionRefs.add(cleanRef);
    inboundConfirmations.unshift(record);
    if (inboundConfirmations.length > 200) inboundConfirmations.pop();

    res.status(202).json({
      status: 'accepted',
      message: 'Confirmation enregistrée pour rapprochement sécurisé.',
      confirmationId: record.id,
      transactionRef: record.transactionRef,
      formatDetected: record.formatDetected,
    });
  },
);

/**
 * Dispatches Macro 1 client SMS webhook (payment instructions or 6-digit validation code).
 * Queues persistently in memory if webhook URL is unset or temporarily unavailable.
 */
app.post(
  '/api/macrodroid/dispatch-client-sms',
  requireFirebaseAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = DispatchClientSmsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données SMS invalides.' });
      return;
    }

    const { eventType, orderId, recipientPhone, message, metadata } = parsed.data;
    const cfg = getServerConfig();

    // Only verified admins can dispatch validation_code_sms
    if (eventType === 'validation_code_sms') {
      const email = req.authUser?.email?.toLowerCase() || '';
      if (!req.authUser?.emailVerified || email !== 'golusnmbuyitshiyombo@gmail.com') {
        res.status(403).json({ error: 'Seule l’administration peut envoyer un code de validation.' });
        return;
      }
    }

    const payload: Record<string, unknown> = {
      event: eventType,
      macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.clientsEvents,
      orderId,
      recipientPhone,
      message,
      metadata: metadata || {},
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
      outboundJobs.unshift(job);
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
    outboundJobs.unshift(job);
    if (outboundJobs.length > 200) outboundJobs.pop();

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
 * Dispatches Macro 2 daily report webhook (separate USD and CDF totals) to admin phones.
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
    const { reportDate, summaryText, metrics } = parsed.data;
    const payload: Record<string, unknown> = {
      event: 'daily_report',
      macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
      reportDate,
      adminPhones: cfg.adminPhones,
      summaryText,
      metrics: metrics || {},
      timezone: 'Africa/Lubumbashi',
      generatedAt: new Date().toISOString(),
    };

    const job: OutboundSmsJob = {
      id: `rpt_${crypto.randomBytes(6).toString('hex')}`,
      target: 'daily_report',
      eventType: 'daily_report',
      recipientPhones: cfg.adminPhones,
      payload,
      status: 'queued',
      attempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (!cfg.macrodroidWebhookDailyReportUrl) {
      job.lastError = 'MACRODROID_WEBHOOK_DAILY_REPORT_URL non configurée.';
      outboundJobs.unshift(job);
      res.status(202).json({
        status: 'queued',
        jobId: job.id,
        message: 'Rapport généré et mis en file d’attente (URL Macro 2 à configurer).',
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
    outboundJobs.unshift(job);

    res.status(result.ok ? 200 : 202).json({
      status: job.status,
      jobId: job.id,
      attempts: job.attempts,
      message: result.ok
        ? 'Rapport quotidien transmis à MacroDroid.'
        : 'Rapport conservé en file d’attente pour nouvelle tentative.',
    });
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
    const lub = getLubumbashiTime();
    res.json({
      lubumbashiNow: `${lub.date} ${lub.time}`,
      confirmEndpointExpected: cfg.publicBaseUrl
        ? `${cfg.publicBaseUrl}${cfg.confirmEndpointPath}`
        : `https://URL-PUBLIQUE-DE-L-APPLICATION${cfg.confirmEndpointPath}`,
      configured: {
        macro1ClientsWebhook: Boolean(cfg.macrodroidWebhookClientsUrl),
        macro2DailyReportWebhook: Boolean(cfg.macrodroidWebhookDailyReportUrl),
        macro4ConfirmationsUrl: Boolean(cfg.macrodroidWebhookConfirmationsUrl),
        macrodroidSecret: Boolean(cfg.macrodroidWebhookSecret),
        publicUrl: Boolean(cfg.publicBaseUrl),
        adminPhonesCount: cfg.adminPhones.length,
      },
      provisionalMacroIds: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds,
      inboundConfirmations: inboundConfirmations.slice(0, 50),
      outboundJobs: outboundJobs.slice(0, 50),
      lastScheduledDailyReportDate,
    });
  },
);

app.post(
  '/api/admin/ack-confirmation',
  requireAdminAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.body?.confirmationId || '');
    const record = inboundConfirmations.find((item) => item.id === id);
    if (!record) {
      res.status(404).json({ error: 'Confirmation introuvable.' });
      return;
    }
    record.acknowledged = true;
    res.json({ ok: true, id: record.id });
  },
);

app.post(
  '/api/admin/retry-outbox',
  requireAdminAuth,
  async (_req: AuthenticatedRequest, res: Response) => {
    const cfg = getServerConfig();
    let retried = 0;
    let succeeded = 0;
    for (const job of outboundJobs) {
      if (job.status === 'sent') continue;
      const url =
        job.target === 'clients'
          ? cfg.macrodroidWebhookClientsUrl
          : cfg.macrodroidWebhookDailyReportUrl;
      if (!url) continue;
      retried++;
      const resCall = await dispatchWebhookWithRetry(url, job.payload, cfg.macrodroidWebhookSecret, 2);
      job.attempts += resCall.attempts;
      job.status = resCall.ok ? 'sent' : 'failed';
      job.lastError = resCall.error;
      job.updatedAt = new Date().toISOString();
      if (resCall.ok) succeeded++;
    }
    res.json({ retried, succeeded });
  },
);

/**
 * Issues a short-lived (2-minute) HMAC download ticket for authenticated verified purchases.
 */
app.post(
  '/api/downloads/ticket',
  requireFirebaseAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const parsed = DownloadTicketSchema.safeParse(req.body);
    if (!parsed.success || !req.authUser) {
      res.status(400).json({ error: 'Paramètres de téléchargement invalides.' });
      return;
    }
    const ticket = createDownloadTicket({
      uid: req.authUser.uid,
      orderId: parsed.data.orderId,
      bookId: parsed.data.bookId,
      title: parsed.data.title,
      author: parsed.data.author,
      publisher: parsed.data.publisher,
      year: parsed.data.year,
      synopsis: parsed.data.synopsis,
      excerpt: parsed.data.excerpt,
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
  const ticketStr = String(req.query.ticket || '');
  const payload = verifyDownloadTicket(ticketStr);
  if (!payload) {
    res.status(403).json({
      error: 'Lien de téléchargement expiré ou non autorisé. Veuillez relancer depuis votre commande.',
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
    res.setHeader('Content-Disposition', `attachment; filename="librairie-koeur-${safeFilename}.pdf"`);
    res.setHeader('Cache-Control', 'no-store, private');
    res.send(Buffer.from(bytes));
  } catch {
    res.status(500).json({ error: 'Impossible de générer le PDF pour le moment.' });
  }
});

// --- Daily 18:00 Africa/Lubumbashi scheduler hook ---
setInterval(() => {
  const lub = getLubumbashiTime();
  if (lub.time === '18:00' && lastScheduledDailyReportDate !== lub.date) {
    lastScheduledDailyReportDate = lub.date;
    const cfg = getServerConfig();
    const summaryText = `[Librairie Kœur — ${lub.date} 18:00 Lubumbashi]\nRapport automatique planifié. Ouvrez l'espace Administration pour publier le bilan consolidé USD/CDF vers Macro 2.`;
    outboundJobs.unshift({
      id: `sched_${crypto.randomBytes(5).toString('hex')}`,
      target: 'daily_report',
      eventType: 'scheduled_daily_report_tick',
      recipientPhones: cfg.adminPhones,
      payload: {
        event: 'daily_report_tick',
        reportDate: lub.date,
        macroId: DEFAULT_PUBLIC_CONFIG.provisionalMacroIds.dailyReport,
        summaryText,
      },
      status: 'queued',
      attempts: 0,
      lastError: cfg.macrodroidWebhookDailyReportUrl
        ? 'En attente de consolidation Firestore depuis la console admin.'
        : 'MACRODROID_WEBHOOK_DAILY_REPORT_URL non configurée.',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
}, 30_000);

async function startServer() {
  const cfg = getServerConfig();
  const isProd = process.env.NODE_ENV === 'production';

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

startServer().catch((err) => {
  console.error('Échec du démarrage serveur:', err);
  process.exit(1);
});
