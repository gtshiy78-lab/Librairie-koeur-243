export type BookCategory =
  | 'Romans'
  | 'Essais & Histoire'
  | 'Poésie'
  | 'Beaux-livres'
  | 'Jeunesse';

export type PaymentCurrency = 'USD' | 'CDF';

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

export interface Book {
  id: string;
  title: string;
  subtitle?: string;
  author: string;
  category: BookCategory;
  publisher: string;
  year: number;
  pages: number;
  isbn: string;
  format: string;
  language: string;
  priceUsd: number;
  hardcoverPriceUsd?: number;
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
  quantity: number;
  unitPriceUsd: number;
}

export interface OrderItemSnapshot {
  bookId: string;
  title: string;
  author: string;
  publisher: string;
  year: number;
  quantity: number;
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
  formatDetected: string;
  acknowledged: boolean;
  ingestedAt: string;
}

export interface OutboundSmsJob {
  id: string;
  target: 'clients' | 'daily_report';
  eventType: string;
  recipientPhones: string[];
  status: 'sent' | 'queued' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminIntegrationStatus {
  lubumbashiNow: string;
  confirmEndpointExpected: string;
  configured: {
    macro1ClientsWebhook: boolean;
    macro2DailyReportWebhook: boolean;
    macro4ConfirmationsUrl: boolean;
    macrodroidSecret: boolean;
    publicUrl: boolean;
    adminPhonesCount: number;
  };
  provisionalMacroIds: {
    clientsEvents: string;
    dailyReport: string;
  };
  inboundConfirmations: InboundConfirmation[];
  outboundJobs: OutboundSmsJob[];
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
