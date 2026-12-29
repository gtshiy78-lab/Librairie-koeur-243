import fs from 'fs';
import path from 'path';
import type { OutboundDeliveryStatus, OutboundSmsDiagnostics } from './macrodroidClient';
import type { SenderVerificationStatus } from './smsParser';

export type ConfirmationStatus =
  | 'pending'
  | 'matched'
  | 'unmatched'
  | 'unexpected'
  | 'rejected'
  | 'duplicate'
  | 'manual_review';

export interface InboundConfirmationRecord {
  id: string;
  payerName: string;
  payerPhone: string | null;
  amountReceived: number;
  currency: 'USD' | 'CDF';
  transactionRef: string;
  receivedAt: string;
  rawSms: string;
  senderNumber: string | null;
  senderVerified: SenderVerificationStatus;
  formatDetected: string;
  reconciliationStatus: ConfirmationStatus;
  matchedOrderId: string | null;
  candidateOrderIds: string[];
  decisionReason: string;
  paymentValidated: boolean;
  acknowledged: boolean;
  ingestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export type DailyReportTaskStatus =
  | 'queued'
  | 'webhook_dispatched'
  | 'message_sent'
  | 'failed';

export interface DailyReportSmsTask {
  messageId: string;
  jobId: string;
  reportDate: string;
  phone: string;
  smsText: string;
  messageIndex: number;
  totalMessages: number;
  status: DailyReportTaskStatus;
  attempts: number;
  nextRetryAtMs?: number;
  lastError?: string;
  httpStatus?: number;
  responsePreview?: string;
  dispatchedAt?: string;
  confirmedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboundSmsJob {
  id: string;
  target: 'clients' | 'daily_report';
  eventType: string;
  orderId?: string;
  idempotencyKey?: string;
  recipientPhones: string[];
  payload: Record<string, unknown>;
  status: OutboundDeliveryStatus;
  attempts: number;
  lastError?: string;
  diagnostics?: OutboundSmsDiagnostics;
  reportDate?: string;
  smsPartsCount?: number;
  totalTasksCount?: number;
  dispatchedTasksCount?: number;
  sentTasksCount?: number;
  failedTasksCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MirroredOrder {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  currency: 'CDF' | 'USD';
  subtotal: number;
  creditApplied: number;
  amountDue: number;
  payerPhone: string;
  payerName?: string;
  status: 'pending_payment' | 'needs_review' | 'confirmed' | 'expired';
  expiresAtMs: number;
  items: Array<{
    bookId: string;
    title: string;
    unitPrice: number;
  }>;
  surplusAmount?: number;
  surplusChoice?: 'none' | 'credit' | 'refund';
  refundStatus?: 'none' | 'pending' | 'completed';
  netRefundAmount?: number;
  codeValidated?: boolean;
  validationCodeHash?: string;
  createdAtIso?: string;
}

export interface StoredDailyReport {
  reportDate: string;
  jobId?: string;
  totalOrders: number;
  totalBooksSold: number;
  salesCdf: number;
  salesUsd: number;
  receivedCdf: number;
  receivedUsd: number;
  smsText: string;
  smsParts: string[];
  adminPhones: string[];
  dispatchStatus: OutboundDeliveryStatus;
  totalTasksCount?: number;
  sentTasksCount?: number;
  failedTasksCount?: number;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  confirmationId?: string;
  transactionRef?: string;
  orderId?: string;
  previousStatus?: ConfirmationStatus;
  newStatus?: ConfirmationStatus;
  note: string;
}

export interface PersistedStoreState {
  version: number;
  updatedAt: string;
  processedTransactionRefs: string[];
  inboundConfirmations: InboundConfirmationRecord[];
  outboundJobs: OutboundSmsJob[];
  dailyReportTasks: DailyReportSmsTask[];
  sentReportDates: string[];
  dailyReports: StoredDailyReport[];
  auditLogs: AuditLogEntry[];
  mirroredOrders: MirroredOrder[];
  lastScheduledDailyReportDate: string;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), '.data', 'koeur_store.json');

function createEmptyState(): PersistedStoreState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    processedTransactionRefs: [],
    inboundConfirmations: [],
    outboundJobs: [],
    dailyReportTasks: [],
    sentReportDates: [],
    dailyReports: [],
    auditLogs: [],
    mirroredOrders: [],
    lastScheduledDailyReportDate: '',
  };
}

/**
 * Durable atomic JSON persistence store (write temp + rename, mode 0600).
 * Keeps operational state across process restarts without requiring a paid external DB.
 */
export class KoeurDurableStore {
  private readonly filePath: string;
  private state: PersistedStoreState;
  private refSet: Set<string>;
  private sentReportDateSet: Set<string>;

  constructor(customPath?: string) {
    this.filePath = customPath || process.env.KOEUR_STORE_PATH || DEFAULT_STORE_PATH;
    this.state = this.loadFromDisk();
    this.refSet = new Set(this.state.processedTransactionRefs);
    this.sentReportDateSet = new Set(this.state.sentReportDates);
  }

  private loadFromDisk(): PersistedStoreState {
    try {
      if (!fs.existsSync(this.filePath)) {
        return createEmptyState();
      }
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedStoreState>;
      return {
        ...createEmptyState(),
        ...parsed,
        processedTransactionRefs: Array.isArray(parsed.processedTransactionRefs)
          ? parsed.processedTransactionRefs
          : [],
        inboundConfirmations: Array.isArray(parsed.inboundConfirmations)
          ? parsed.inboundConfirmations
          : [],
        outboundJobs: Array.isArray(parsed.outboundJobs) ? parsed.outboundJobs : [],
        dailyReportTasks: Array.isArray(parsed.dailyReportTasks) ? parsed.dailyReportTasks : [],
        sentReportDates: Array.isArray(parsed.sentReportDates) ? parsed.sentReportDates : [],
        dailyReports: Array.isArray(parsed.dailyReports) ? parsed.dailyReports : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        mirroredOrders: Array.isArray(parsed.mirroredOrders) ? parsed.mirroredOrders : [],
        lastScheduledDailyReportDate:
          typeof parsed.lastScheduledDailyReportDate === 'string'
            ? parsed.lastScheduledDailyReportDate
            : '',
      };
    } catch {
      return createEmptyState();
    }
  }

  private persistAtomic() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.state.updatedAt = new Date().toISOString();
    this.state.processedTransactionRefs = Array.from(this.refSet);
    this.state.sentReportDates = Array.from(this.sentReportDateSet);

    const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  getFilePath() {
    return this.filePath;
  }

  hasTransactionRef(ref: string): boolean {
    return this.refSet.has(ref.toUpperCase());
  }

  addConfirmation(record: InboundConfirmationRecord, registerRef = true): void {
    const upperRef = record.transactionRef.toUpperCase();
    if (registerRef) {
      this.refSet.add(upperRef);
    }
    this.state.inboundConfirmations.unshift(record);
    if (this.state.inboundConfirmations.length > 500) {
      this.state.inboundConfirmations = this.state.inboundConfirmations.slice(0, 500);
    }
    this.persistAtomic();
  }

  updateConfirmation(
    id: string,
    patch: Partial<InboundConfirmationRecord>,
  ): InboundConfirmationRecord | null {
    const record = this.state.inboundConfirmations.find((c) => c.id === id);
    if (!record) return null;
    Object.assign(record, patch);
    this.persistAtomic();
    return record;
  }

  getConfirmations(limit = 100): InboundConfirmationRecord[] {
    return this.state.inboundConfirmations.slice(0, limit);
  }

  getAllConfirmations(): InboundConfirmationRecord[] {
    return [...this.state.inboundConfirmations];
  }

  getConfirmationById(id: string): InboundConfirmationRecord | undefined {
    return this.state.inboundConfirmations.find((c) => c.id === id);
  }

  addOutboundJob(job: OutboundSmsJob): void {
    this.state.outboundJobs.unshift(job);
    if (this.state.outboundJobs.length > 500) {
      this.state.outboundJobs = this.state.outboundJobs.slice(0, 500);
    }
    this.persistAtomic();
  }

  updateOutboundJob(id: string, patch: Partial<OutboundSmsJob>): void {
    const job = this.state.outboundJobs.find((j) => j.id === id);
    if (!job) return;
    Object.assign(job, patch);
    this.persistAtomic();
  }

  getOutboundJobs(limit = 100): OutboundSmsJob[] {
    return this.state.outboundJobs.slice(0, limit);
  }

  getAllOutboundJobs(): OutboundSmsJob[] {
    return [...this.state.outboundJobs];
  }

  addDailyReportTasks(tasks: DailyReportSmsTask[]): void {
    const existingIds = new Set(this.state.dailyReportTasks.map((t) => t.messageId));
    const added: DailyReportSmsTask[] = [];
    for (const task of tasks) {
      if (!existingIds.has(task.messageId)) {
        existingIds.add(task.messageId);
        added.push(task);
      }
    }
    if (added.length === 0) return;
    // Keep insertion order within added batch; retain up to 2000 latest tasks
    this.state.dailyReportTasks = [...this.state.dailyReportTasks, ...added].slice(-2000);
    this.persistAtomic();
  }

  updateDailyReportTask(
    messageId: string,
    patch: Partial<DailyReportSmsTask>,
  ): DailyReportSmsTask | null {
    const task = this.state.dailyReportTasks.find((t) => t.messageId === messageId);
    if (!task) return null;
    Object.assign(task, patch);
    this.persistAtomic();
    return task;
  }

  getDailyReportTaskById(messageId: string): DailyReportSmsTask | undefined {
    return this.state.dailyReportTasks.find((t) => t.messageId === messageId);
  }

  getDailyReportTasksByJobId(jobId: string): DailyReportSmsTask[] {
    return this.state.dailyReportTasks.filter((t) => t.jobId === jobId);
  }

  getPendingDailyReportTasks(): DailyReportSmsTask[] {
    return this.state.dailyReportTasks.filter(
      (t) => t.status === 'queued' || t.status === 'failed',
    );
  }

  getAllDailyReportTasks(): DailyReportSmsTask[] {
    return [...this.state.dailyReportTasks];
  }

  hasReportBeenSent(reportDate: string): boolean {
    return this.sentReportDateSet.has(reportDate);
  }

  saveDailyReport(report: StoredDailyReport, markSent: boolean): void {
    this.state.dailyReports = [
      report,
      ...this.state.dailyReports.filter((r) => r.reportDate !== report.reportDate),
    ].slice(0, 90);
    if (markSent) {
      this.sentReportDateSet.add(report.reportDate);
    }
    this.persistAtomic();
  }

  getDailyReports(limit = 30): StoredDailyReport[] {
    return this.state.dailyReports.slice(0, limit);
  }

  appendAuditLog(entry: AuditLogEntry): void {
    this.state.auditLogs.unshift(entry);
    if (this.state.auditLogs.length > 1000) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 1000);
    }
    this.persistAtomic();
  }

  getAuditLogs(limit = 100): AuditLogEntry[] {
    return this.state.auditLogs.slice(0, limit);
  }

  syncMirroredOrders(orders: MirroredOrder[]): void {
    this.state.mirroredOrders = orders.slice(0, 500);
    this.persistAtomic();
  }

  upsertMirroredOrder(order: MirroredOrder): MirroredOrder {
    const idx = this.state.mirroredOrders.findIndex((o) => o.id === order.id);
    if (idx >= 0) {
      const existing = this.state.mirroredOrders[idx];
      // Never allow downgrading a confirmed order or extending an existing expiry window
      if (existing.status === 'confirmed' || existing.status === 'expired') {
        return existing;
      }
      const merged: MirroredOrder = {
        ...existing,
        ...order,
        expiresAtMs: Math.min(existing.expiresAtMs, order.expiresAtMs),
      };
      this.state.mirroredOrders[idx] = merged;
      this.persistAtomic();
      return merged;
    }
    this.state.mirroredOrders.unshift(order);
    if (this.state.mirroredOrders.length > 500) {
      this.state.mirroredOrders = this.state.mirroredOrders.slice(0, 500);
    }
    this.persistAtomic();
    return order;
  }

  updateMirroredOrder(
    orderId: string,
    patch: Partial<MirroredOrder>,
  ): MirroredOrder | null {
    const order = this.state.mirroredOrders.find((o) => o.id === orderId);
    if (!order) return null;
    Object.assign(order, patch);
    this.persistAtomic();
    return order;
  }

  expireOverdueMirroredOrders(nowMs = Date.now()): number {
    let expiredCount = 0;
    for (const order of this.state.mirroredOrders) {
      if (order.status === 'pending_payment' && nowMs >= order.expiresAtMs) {
        order.status = 'expired';
        expiredCount++;
      }
    }
    if (expiredCount > 0) {
      this.persistAtomic();
    }
    return expiredCount;
  }

  getMirroredOrders(): MirroredOrder[] {
    return [...this.state.mirroredOrders];
  }

  getLastScheduledDailyReportDate(): string {
    return this.state.lastScheduledDailyReportDate;
  }

  setLastScheduledDailyReportDate(date: string): void {
    this.state.lastScheduledDailyReportDate = date;
    this.persistAtomic();
  }

  getStats() {
    return {
      processedRefsCount: this.refSet.size,
      confirmationsCount: this.state.inboundConfirmations.length,
      outboundJobsCount: this.state.outboundJobs.length,
      mirroredOrdersCount: this.state.mirroredOrders.length,
      auditLogsCount: this.state.auditLogs.length,
    };
  }
}
