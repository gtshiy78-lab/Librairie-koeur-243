export type BookCategory =
  | 'Spiritualité'
  | 'Romans'
  | 'Essais & Histoire'
  | 'Poésie'
  | 'Beaux-livres'
  | 'Jeunesse';

export type PaymentCurrency = 'CDF' | 'USD';

export type ConfirmationStatus =
  | 'pending'
  | 'matched'
  | 'unmatched'
  | 'unexpected'
  | 'rejected'
  | 'duplicate'
  | 'manual_review';

export type SenderVerificationStatus = 'verified' | 'unverified_sender' | 'missing_sender';

export type EditionType = 'Broché' | 'Relié';

export type OrderStatus = 'pending_payment' | 'needs_review' | 'confirmed' | 'expired';

export type SurplusChoice = 'none' | 'credit' | 'refund';

export type RefundStatus = 'none' | 'pending' | 'completed';

export type JacketTheme =
  | 'ivory'
  | 'cobalt'
  | 'charcoal'
  | 'slate'
  | 'moss'
  | 'sand'
  | 'burgundy'
  | 'ochre';

export interface BookChapter {
  number: number;
  title: string;
  page: number;
}

export interface Book {
  id: string;
  title: string;
  originalTitle?: string;
  subtitle?: string;
  author: string;
  translator?: string;
  editionNote?: string;
  category: BookCategory;
  publisher: string;
  year: number;
  pages: number;
  isbn: string;
  format: string;
  language: string;
  priceCdf: number;
  priceUsd: number;
  hardcoverPriceUsd?: number;
  isTestPrice?: boolean;
  hasAttachedPdf?: boolean;
  rightsNote?: string;
  chapters?: BookChapter[];
  stockCount: number;
  featured: boolean;
  editorialTag?: string;
  imageUrl?: string;
  jacketTheme: JacketTheme;
  synopsis: string;
  excerpt: string;
  librarianNote: string;
}

export interface CartItem {
  bookId: string;
  edition: EditionType;
  unitPriceCdf: number;
  unitPriceUsd: number;
}

export interface OrderItemSnapshot {
  bookId: string;
  title: string;
  author: string;
  publisher: string;
  year: number;
  unitPrice: number;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  phone?: string;
  creditUsd: number;
  creditCdf: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OrderRecord {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  currency: PaymentCurrency;
  subtotal: number;
  creditApplied: number;
  amountDue: number;
  payerPhone: string;
  payerName?: string;
  beneficiaryName: string;
  beneficiaryPhone: string;
  status: OrderStatus;
  expiresAtMs: number;
  items: OrderItemSnapshot[];
  validationCodeHash?: string;
  codeValidated: boolean;
  submittedCodeHash?: string;
  codeUsedAt?: unknown;
  transactionRef?: string;
  amountReceived?: number;
  surplusAmount: number;
  surplusChoice: SurplusChoice;
  transferFee: number;
  netRefundAmount: number;
  refundStatus: RefundStatus;
  refundedAt?: unknown;
  smsInstructionsStatus?: string;
  smsCodeStatus?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UssdGuide {
  operator: string;
  steps: string[];
}

export interface PublicAppConfig {
  appName: string;
  beneficiaryName: string;
  beneficiaryPhone: string;
  paymentWindowMinutes: number;
  usdToCdfRate: number;
  supportedPrefixes: string[];
  trustedSmsSenders: string[];
  provisionalMacroIds: {
    clientsEvents: string;
    dailyReport: string;
  };
  ussdGuides: UssdGuide[];
  publicBaseUrl: string | null;
  confirmEndpointPath: string;
}

export interface InboundConfirmation {
  id: string;
  payerName: string;
  payerPhone: string | null;
  amountReceived: number;
  currency: PaymentCurrency;
  transactionRef: string;
  receivedAt: string;
  rawSms: string;
  senderNumber?: string | null;
  senderVerified?: SenderVerificationStatus;
  formatDetected: string;
  reconciliationStatus?: ConfirmationStatus;
  matchedOrderId?: string | null;
  candidateOrderIds?: string[];
  decisionReason?: string;
  paymentValidated?: boolean;
  acknowledged: boolean;
  ingestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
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

export type OutboundDeliveryStatus =
  | 'queued'
  | 'webhook_dispatched'
  | 'macrodroid_received'
  | 'sms_sent'
  | 'failed'
  | 'sent';

export type DailyReportTaskStatus =
  | 'queued'
  | 'webhook_dispatched'
  | 'message_sent'
  | 'failed';

export interface DailyReportSmsTaskSummary {
  messageId: string;
  jobId: string;
  reportDate: string;
  maskedPhone: string;
  messageIndex: number;
  totalMessages: number;
  smsLength: number;
  status: DailyReportTaskStatus;
  attempts: number;
  httpStatus?: number;
  lastError?: string;
  dispatchedAt?: string;
  confirmedAt?: string;
  updatedAt: string;
}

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

export interface OutboundSmsJob {
  id: string;
  target: 'clients' | 'daily_report';
  eventType: string;
  orderId?: string;
  recipientPhones: string[];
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
  tasks?: DailyReportSmsTaskSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface StoredDailyReportSummary {
  reportDate: string;
  jobId?: string;
  totalOrders: number;
  totalBooksSold: number;
  salesCdf: number;
  salesUsd: number;
  receivedCdf: number;
  receivedUsd: number;
  smsPartsCount?: number;
  totalTasksCount?: number;
  sentTasksCount?: number;
  failedTasksCount?: number;
  dispatchStatus: OutboundDeliveryStatus;
  createdAt: string;
}

export interface AdminIntegrationStatus {
  lubumbashiNow: string;
  confirmEndpointExpected: string;
  configured: {
    macro1ClientsWebhook: boolean;
    macro2DailyReportWebhook: boolean;
    macrodroidSecret: boolean;
    downloadTokenSecret: boolean;
    publicUrl: boolean;
    adminPhonesCount: number;
  };
  dailyReportWebhookEvent?: string;
  provisionalMacroIds: {
    clientsEvents: string;
    dailyReport: string;
  };
  storeStats?: {
    processedRefsCount: number;
    confirmationsCount: number;
    outboundJobsCount: number;
    mirroredOrdersCount: number;
    auditLogsCount: number;
  };
  inboundConfirmations: InboundConfirmation[];
  outboundJobs: OutboundSmsJob[];
  dailyReports?: StoredDailyReportSummary[];
  auditLogs?: AuditLogEntry[];
  lastScheduledDailyReportDate: string;
}

export interface DailyReportRecord {
  reportDate: string;
  totalOrders: number;
  totalBooksSold: number;
  salesUsd: number;
  salesCdf: number;
  receivedUsd: number;
  receivedCdf: number;
  summaryText: string;
  dispatchStatus: 'sent' | 'queued' | 'pending';
  createdAt?: unknown;
}

export interface LiteraryEvent {
  id: string;
  dateLabel: string;
  time: string;
  title: string;
  guest: string;
  kind: string;
  location: string;
  seatsLeft: number;
}
