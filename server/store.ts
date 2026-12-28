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
  totalOrders: number;
  totalBooksSold: number;
  salesCdf: number;
  salesUsd: number;
  receivedCdf: number;
  receivedUsd: number;
  smsText: string;
  smsParts: string[];
  adminPhones: string[];
  dispatchStatus: 'sent' | 'queued' | 'failed';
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
