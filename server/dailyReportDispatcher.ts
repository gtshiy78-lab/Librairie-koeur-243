import crypto from 'crypto';
import { normalizeAdminPhone, sanitizeSmsAsciiText, splitSmsIntoParts } from './dailyReport';
import { maskPhoneForLogs, type OutboundDeliveryStatus } from './macrodroidClient';
import type { DailyReportSmsTask, KoeurDurableStore } from './store';

export const DAILY_REPORT_SMS_PAUSE_MS = 2000;
export const DAILY_REPORT_SMS_MAX_CHARS = 480;

export interface DailyReportSingleSmsPayload extends Record<string, unknown> {
  phone: string;
  smsText: string;
  jobId: string;
  reportDate: string;
  messageId: string;
  messageIndex: number;
  totalMessages: number;
}

export interface SingleWebhookDispatchResult {
  ok: boolean;
  attempts: number;
  httpStatus?: number;
  responsePreview?: string;
  error?: string;
}

export interface DailyReportAggregationResult {
  jobId: string;
  status: OutboundDeliveryStatus;
  totalTasks: number;
  queuedCount: number;
  dispatchedCount: number;
  sentCount: number;
  failedCount: number;
}

/**
 * Progressive backoff delay (30s, 2m, 5m, 15m, 30m) for failed individual SMS tasks.
 */
export function computeDailyReportBackoffMs(attempts: number): number {
  const schedule = [30_000, 120_000, 300_000, 900_000, 1_800_000];
  const idx = Math.max(0, Math.min(schedule.length - 1, Math.floor(attempts) - 1));
  return schedule[idx];
}

/**
 * Validates and deduplicates admin recipient numbers while strictly preserving leading zero.
 */
export function normalizeAdminPhonesList(rawPhones: string[]): {
  validPhones: string[];
  invalidPhones: string[];
} {
  const validPhones: string[] = [];
  const invalidPhones: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawPhones) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const normalized = normalizeAdminPhone(trimmed);
    if (!normalized) {
      invalidPhones.push(trimmed);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      validPhones.push(normalized);
    }
  }
  return { validPhones, invalidPhones };
}

/**
 * Validates one individual Macro 2 SMS payload before sending.
 */
export function validateDailyReportSmsPayload(
  payload: Partial<DailyReportSingleSmsPayload>,
  maxChars = DAILY_REPORT_SMS_MAX_CHARS,
): { ok: boolean; error?: string } {
  if (typeof payload.phone !== 'string' || !/^0[0-9]{9}$/.test(payload.phone)) {
    return { ok: false, error: 'Le champ "phone" doit contenir exactement 10 chiffres avec le zéro initial.' };
  }
  if (typeof payload.smsText !== 'string' || payload.smsText.trim().length < 1) {
    return { ok: false, error: 'Le champ "smsText" est vide.' };
  }
  if (payload.smsText.length > maxChars) {
    return { ok: false, error: `Le champ "smsText" dépasse ${maxChars} caractères après pagination.` };
  }
  if (typeof payload.jobId !== 'string' || payload.jobId.trim().length < 3) {
    return { ok: false, error: 'Identifiant "jobId" invalide.' };
  }
  if (typeof payload.reportDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.reportDate)) {
    return { ok: false, error: 'Format "reportDate" invalide (attendu YYYY-MM-DD).' };
  }
  if (typeof payload.messageId !== 'string' || payload.messageId.trim().length < 3) {
    return { ok: false, error: 'Identifiant "messageId" invalide.' };
  }
  if (
    typeof payload.messageIndex !== 'number' ||
    !Number.isInteger(payload.messageIndex) ||
    payload.messageIndex < 1 ||
    typeof payload.totalMessages !== 'number' ||
    !Number.isInteger(payload.totalMessages) ||
    payload.totalMessages < 1 ||
    payload.messageIndex > payload.totalMessages
  ) {
    return { ok: false, error: 'Pagination "messageIndex" / "totalMessages" incohérente.' };
  }
  return { ok: true };
}

/**
 * Builds the exact JSON payload expected by Macro 2 (one SMS per webhook call).
 */
export function buildSingleDailyReportSmsPayload(
  task: DailyReportSmsTask,
): DailyReportSingleSmsPayload {
  return {
    phone: String(task.phone),
    smsText: String(task.smsText),
    jobId: String(task.jobId),
    reportDate: String(task.reportDate),
    messageId: String(task.messageId),
    messageIndex: task.messageIndex,
    totalMessages: task.totalMessages,
  };
}

/**
 * Ensures an array of SMS texts for one recipient is cleanly paginated ("[1/N] ..."),
 * safe ASCII, ordered, and strictly <= maxChars after prefix.
 */
function prepareRecipientParts(params: {
  rawText?: string;
  rawParts?: string[];
  maxChars: number;
}): string[] {
  const { rawText, rawParts, maxChars } = params;
  if (Array.isArray(rawParts) && rawParts.length > 0) {
    const cleanedBodies = rawParts
      .map((p) => sanitizeSmsAsciiText(String(p || '').replace(/^\[\d+\/\d+\]\s*/, '')))
      .filter(Boolean);
    if (cleanedBodies.length === 0) return [];
    // If every body + its "[i/N] " prefix fits cleanly, preserve the exact requested split.
    const total = cleanedBodies.length;
    const candidate = cleanedBodies.map((body, idx) => `[${idx + 1}/${total}] ${body}`);
    if (candidate.every((p) => p.length <= maxChars)) {
      return candidate;
    }
    // Otherwise re-split the combined content safely on word boundaries.
    return splitSmsIntoParts(cleanedBodies.join('\n'), maxChars, { alwaysPaginate: true });
  }
  if (rawText) {
    return splitSmsIntoParts(rawText, maxChars, { alwaysPaginate: true });
  }
  return [];
}

/**
 * Creates independent, ordered SMS task sequences for each configured administrator.
 * Example: Admin 1 gets messageIndex 1..2 of 2; Admin 2 gets messageIndex 1..3 of 3.
 * Every SMS receives its own unique messageId.
 */
export function buildDailyReportSmsTasks(params: {
  jobId: string;
  reportDate: string;
  adminPhones: string[];
  smsText?: string;
  smsParts?: string[];
  recipientContentMap?: Record<string, { smsText?: string; smsParts?: string[] }>;
  maxChars?: number;
  nowIso?: string;
}): DailyReportSmsTask[] {
  const {
    jobId,
    reportDate,
    adminPhones,
    smsText,
    smsParts,
    recipientContentMap,
    maxChars = DAILY_REPORT_SMS_MAX_CHARS,
    nowIso = new Date().toISOString(),
  } = params;

  const tasks: DailyReportSmsTask[] = [];
  adminPhones.forEach((phone, adminIdx) => {
    const custom = recipientContentMap?.[phone];
    const parts = prepareRecipientParts({
      rawText: custom?.smsText ?? smsText,
      rawParts: custom?.smsParts ?? smsParts,
      maxChars,
    });
    const totalMessages = parts.length;
    parts.forEach((partText, partIdx) => {
      const messageIndex = partIdx + 1;
      const messageId = `${jobId}_a${adminIdx + 1}_m${messageIndex}_${crypto.randomBytes(3).toString('hex')}`;
      tasks.push({
        messageId,
        jobId,
        reportDate,
        phone,
        smsText: partText,
        messageIndex,
        totalMessages,
        status: 'queued',
        attempts: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    });
  });

  return tasks;
}

/**
 * Aggregates individual task statuses into the parent daily report status.
 * IMPORTANT: A report becomes "sms_sent" ONLY when 100% of expected tasks received "message_sent".
 * Note: "message_sent" indicates MacroDroid executed the SMS send action, NOT carrier delivery proof.
 */
export function aggregateDailyReportJobStatus(
  store: KoeurDurableStore,
  jobId: string,
): DailyReportAggregationResult | null {
  const tasks = store.getDailyReportTasksByJobId(jobId);
  if (tasks.length === 0) return null;

  let queuedCount = 0;
  let dispatchedCount = 0;
  let sentCount = 0;
  let failedCount = 0;

  for (const t of tasks) {
    if (t.status === 'message_sent') sentCount++;
    else if (t.status === 'webhook_dispatched') dispatchedCount++;
    else if (t.status === 'failed') failedCount++;
    else queuedCount++;
  }

  const totalTasks = tasks.length;
  let status: OutboundDeliveryStatus;
  if (sentCount === totalTasks) {
    status = 'sms_sent';
  } else if (failedCount > 0) {
    status = 'failed';
  } else if (dispatchedCount > 0 || sentCount > 0) {
    status = 'webhook_dispatched';
  } else {
    status = 'queued';
  }

  const nowIso = new Date().toISOString();
  const parentJob = store.getAllOutboundJobs().find((j) => j.id === jobId && j.target === 'daily_report');
  if (parentJob) {
    const failedMessages = tasks.filter((t) => t.status === 'failed' && t.lastError);
    const totalAttempts = tasks.reduce((sum, t) => sum + (t.attempts || 0), 0);
    const lastTaskWithHttp = [...tasks].reverse().find((t) => t.httpStatus !== undefined);
    store.updateOutboundJob(jobId, {
      status,
      attempts: Math.max(parentJob.attempts || 0, totalAttempts),
      lastError:
        failedCount > 0
          ? failedMessages[0]?.lastError || `${failedCount} SMS en échec sur ${totalTasks}.`
          : undefined,
      totalTasksCount: totalTasks,
      dispatchedTasksCount: dispatchedCount,
      sentTasksCount: sentCount,
      failedTasksCount: failedCount,
      diagnostics: {
        maskedPhone:
          parentJob.diagnostics?.maskedPhone ||
          parentJob.recipientPhones.map((p) => maskPhoneForLogs(p)).join(', '),
        hasPhone: parentJob.recipientPhones.length > 0,
        hasSmsText: Boolean(parentJob.payload?.smsText || totalTasks > 0),
        smsTextLength:
          parentJob.diagnostics?.smsTextLength ??
          String(parentJob.payload?.smsText || '').length,
        adminPhonesCount: parentJob.recipientPhones.length,
        maskedAdminPhones: parentJob.recipientPhones.map((p) => maskPhoneForLogs(p)),
        hasSmsParts: true,
        smsPartsCount: parentJob.smsPartsCount ?? totalTasks,
        totalTasksCount: totalTasks,
        dispatchedTasksCount: dispatchedCount,
        sentTasksCount: sentCount,
        failedTasksCount: failedCount,
        ...(lastTaskWithHttp?.httpStatus !== undefined ? { httpStatus: lastTaskWithHttp.httpStatus } : {}),
        ...(lastTaskWithHttp?.responsePreview !== undefined
          ? { responsePreview: lastTaskWithHttp.responsePreview }
          : {}),
        ...(sentCount > 0 ? { phoneConfirmedAt: nowIso } : {}),
      },
      updatedAt: nowIso,
    });

    if (parentJob.reportDate) {
      const storedReport = store
        .getDailyReports(90)
        .find((r) => r.reportDate === parentJob.reportDate);
      if (storedReport) {
        store.saveDailyReport(
          {
            ...storedReport,
            jobId,
            dispatchStatus: status,
            totalTasksCount: totalTasks,
            sentTasksCount: sentCount,
            failedTasksCount: failedCount,
          },
          status === 'sms_sent',
        );
      }
    }
  }

  return {
    jobId,
    status,
    totalTasks,
    queuedCount,
    dispatchedCount,
    sentCount,
    failedCount,
  };
}

/**
 * Dispatches daily report SMS tasks strictly sequentially (no parallelism).
 * - Preserves each recipient's own message sequence order (1/N -> N/N).
 * - Stops the remainder of a recipient's sequence if an earlier message fails,
 *   so message 2/N is never dispatched before 1/N succeeds.
 * - Waits `pauseMs` (default 2000ms) between consecutive webhook calls.
 * - Never re-dispatches tasks already in `webhook_dispatched` or `message_sent`.
 * - Never deletes a task on failure; keeps it in the persistent queue with backoff.
 */
export async function dispatchDailyReportTasksSequentially(params: {
  tasks: DailyReportSmsTask[];
  webhookUrl: string;
  secret: string;
  store: KoeurDurableStore;
  dispatchFn: (
    url: string,
    payload: Record<string, unknown>,
    secret: string,
    maxAttempts?: number,
  ) => Promise<SingleWebhookDispatchResult>;
  sleepFn?: (ms: number) => Promise<void>;
  pauseMs?: number;
  respectBackoff?: boolean;
  maxAttemptsPerCall?: number;
  nowMs?: number;
}): Promise<{
  dispatched: number;
  succeeded: number;
  failed: number;
  skipped: number;
  aggregatedByJob: Record<string, DailyReportAggregationResult>;
}> {
  const {
    tasks,
    webhookUrl,
    secret,
    store,
    dispatchFn,
    sleepFn = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    pauseMs = DAILY_REPORT_SMS_PAUSE_MS,
    respectBackoff = false,
    maxAttemptsPerCall = 2,
    nowMs = Date.now(),
  } = params;

  // Group by (jobId, phone) while preserving recipient appearance order, and sort each group by messageIndex
  const groupOrder: string[] = [];
  const groups = new Map<string, DailyReportSmsTask[]>();
  for (const task of tasks) {
    const key = `${task.jobId}::${task.phone}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      groupOrder.push(key);
    }
    groups.get(key)!.push(task);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.messageIndex - b.messageIndex);
  }

  let dispatched = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let hasSentAtLeastOneCall = false;
  const touchedJobIds = new Set<string>();

  for (const groupKey of groupOrder) {
    const recipientTasks = groups.get(groupKey)!;
    let recipientBlocked = false;

    for (const task of recipientTasks) {
      touchedJobIds.add(task.jobId);
      const fresh = store.getDailyReportTaskById(task.messageId) || task;

      // Never re-send already dispatched or confirmed SMS tasks
      if (fresh.status === 'webhook_dispatched' || fresh.status === 'message_sent') {
        skipped++;
        continue;
      }

      // If an earlier SMS in THIS recipient's sequence failed, halt the rest to preserve order
      if (recipientBlocked) {
        skipped++;
        continue;
      }

      if (respectBackoff && fresh.nextRetryAtMs && nowMs < fresh.nextRetryAtMs) {
        skipped++;
        recipientBlocked = true;
        continue;
      }

      const payload = buildSingleDailyReportSmsPayload(fresh);
      const validation = validateDailyReportSmsPayload(payload);
      if (!validation.ok) {
        const nextAttempts = (fresh.attempts || 0) + 1;
        store.updateDailyReportTask(fresh.messageId, {
          status: 'failed',
          attempts: nextAttempts,
          lastError: validation.error,
          nextRetryAtMs: Date.now() + computeDailyReportBackoffMs(nextAttempts),
          updatedAt: new Date().toISOString(),
        });
        failed++;
        recipientBlocked = true;
        continue;
      }

      if (hasSentAtLeastOneCall && pauseMs > 0) {
        await sleepFn(pauseMs);
      }
      hasSentAtLeastOneCall = true;
      dispatched++;

      const result = await dispatchFn(webhookUrl, payload, secret, maxAttemptsPerCall);
      const nextAttempts = (fresh.attempts || 0) + Math.max(1, result.attempts || 1);
      const nowIso = new Date().toISOString();

      if (result.ok) {
        // HTTP 2xx confirms webhook acceptance ONLY — wait for POST /api/macrodroid/report-status ("message_sent").
        store.updateDailyReportTask(fresh.messageId, {
          status: 'webhook_dispatched',
          attempts: nextAttempts,
          httpStatus: result.httpStatus,
          responsePreview: result.responsePreview,
          lastError: undefined,
          nextRetryAtMs: undefined,
          dispatchedAt: nowIso,
          updatedAt: nowIso,
        });
        succeeded++;
      } else {
        store.updateDailyReportTask(fresh.messageId, {
          status: 'failed',
          attempts: nextAttempts,
          httpStatus: result.httpStatus,
          responsePreview: result.responsePreview,
          lastError: result.error || 'Échec réseau webhook rapport.',
          nextRetryAtMs: Date.now() + computeDailyReportBackoffMs(nextAttempts),
          updatedAt: nowIso,
        });
        failed++;
        recipientBlocked = true;
        console.warn(
          `[MacroDroid Rapport SMS] failed job=${fresh.jobId} msg=${fresh.messageId} seq=${fresh.messageIndex}/${fresh.totalMessages} to=${maskPhoneForLogs(fresh.phone)} http=${result.httpStatus ?? 'ERR'} attempts=${nextAttempts}`,
        );
      }
    }
  }

  const aggregatedByJob: Record<string, DailyReportAggregationResult> = {};
  for (const jobId of touchedJobIds) {
    const agg = aggregateDailyReportJobStatus(store, jobId);
    if (agg) aggregatedByJob[jobId] = agg;
  }

  return { dispatched, succeeded, failed, skipped, aggregatedByJob };
}
