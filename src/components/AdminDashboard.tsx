import { LogOut, RefreshCw, Send } from 'lucide-react';
import { FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { BOOKS } from '../data/books';
import {
  AdminIntegrationStatus,
  ConfirmationStatus,
  DailyReportRecord,
  InboundConfirmation,
  OrderRecord,
  PublicAppConfig,
  UserProfile,
} from '../types';
import { formatMoney, normalizeName } from '../utils/crypto';

interface AdminDashboardProps {
  orders: OrderRecord[];
  users: UserProfile[];
  reports: DailyReportRecord[];
  config: PublicAppConfig;
  onConfirmPayment: (params: {
    order: OrderRecord;
    transactionRef: string;
    amountReceived: number;
    transferFee?: number;
  }) => Promise<void>;
  onMarkRefundCompleted: (order: OrderRecord, transferFee: number) => Promise<void>;
  onSaveReport: (report: DailyReportRecord) => Promise<void>;
  onSavePublicConfig: (next: Partial<PublicAppConfig>) => Promise<void>;
  onNotify: (msg: string) => void;
  onSessionExpired?: () => void;
  onAdminLogout?: () => void;
  firestoreAdminBanner?: ReactNode;
}

type AdminTab = 'overview' | 'orders' | 'catalog' | 'macrodroid' | 'reports' | 'settings';
type AdminOrderFilter = 'pending' | 'confirmed' | 'expired' | 'all';
type MacroSubTab = 'status' | 'inbound' | 'audit' | 'outbox';
type ReportSubTab = 'preview' | 'archives';

export function AdminDashboard({
  orders,
  users,
  reports,
  config,
  onConfirmPayment,
  onMarkRefundCompleted,
  onSaveReport,
  onSavePublicConfig,
  onNotify,
  onSessionExpired,
  onAdminLogout,
  firestoreAdminBanner,
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [orderFilter, setOrderFilter] = useState<AdminOrderFilter>('pending');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [macroSubTab, setMacroSubTab] = useState<MacroSubTab>('status');
  const [reportSubTab, setReportSubTab] = useState<ReportSubTab>('preview');
  const [integration, setIntegration] = useState<AdminIntegrationStatus | null>(null);
  const [loadingIntegration, setLoadingIntegration] = useState(false);

  // Manual confirm inputs per order
  const [txRefMap, setTxRefMap] = useState<Record<string, string>>({});
  const [amountMap, setAmountMap] = useState<Record<string, string>>({});
  const [feeMap, setFeeMap] = useState<Record<string, string>>({});

  // Settings form state
  const [beneficiaryName, setBeneficiaryName] = useState(config.beneficiaryName);
  const [beneficiaryPhone, setBeneficiaryPhone] = useState(config.beneficiaryPhone);
  const [usdToCdfRate, setUsdToCdfRate] = useState(String(config.usdToCdfRate));
  const [prefixesText, setPrefixesText] = useState(config.supportedPrefixes.join(', '));
  const [sendersText, setSendersText] = useState(config.trustedSmsSenders.join(', '));

  const fetchIntegrationStatus = useCallback(async () => {
    setLoadingIntegration(true);
    try {
      const res = await fetch('/api/admin/integration-status', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'LibrairieKoeur' },
      });
      if (res.status === 401) {
        onSessionExpired?.();
        return;
      }
      if (res.ok) {
        setIntegration((await res.json()) as AdminIntegrationStatus);
      }
    } finally {
      setLoadingIntegration(false);
    }
  }, [onSessionExpired]);

  const syncOrdersToServer = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/sync-orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LibrairieKoeur',
        },
        body: JSON.stringify({
          orders: orders.map((o) => ({
            id: o.id,
            userId: o.userId,
            userEmail: o.userEmail,
            userName: normalizeName(o.userName),
            currency: o.currency,
            subtotal: o.subtotal,
            creditApplied: o.creditApplied,
            amountDue: o.amountDue,
            payerPhone: o.payerPhone,
            ...(o.payerName ? { payerName: normalizeName(o.payerName) } : {}),
            status: o.status,
            expiresAtMs: o.expiresAtMs,
            items: o.items.map((i) => ({
              bookId: i.bookId,
              title: i.title,
              unitPrice: i.unitPrice,
            })),
            surplusAmount: o.surplusAmount,
            surplusChoice: o.surplusChoice,
            refundStatus: o.refundStatus,
            netRefundAmount: o.netRefundAmount,
            codeValidated: Boolean(o.codeValidated),
            ...(o.validationCodeHash ? { validationCodeHash: o.validationCodeHash } : {}),
            ...(typeof o.createdAt === 'object' &&
            o.createdAt !== null &&
            'toDate' in o.createdAt &&
            typeof (o.createdAt as { toDate: () => Date }).toDate === 'function'
              ? { createdAtIso: (o.createdAt as { toDate: () => Date }).toDate().toISOString() }
              : typeof o.createdAt === 'string'
                ? { createdAtIso: o.createdAt }
                : {}),
          })),
        }),
      });
      if (res.status === 401) {
        onSessionExpired?.();
      }
    } catch {
      // Non-blocking mirror sync
    }
  }, [orders, onSessionExpired]);

  useEffect(() => {
    void fetchIntegrationStatus();
  }, [fetchIntegrationStatus]);

  useEffect(() => {
    if (orders.length > 0) {
      void syncOrdersToServer();
    }
  }, [orders, syncOrdersToServer]);

  // Separate USD & CDF KPIs strictly (never compare or sum directly!)
  const metrics = useMemo(() => {
    const confirmed = orders.filter((o) => o.status === 'confirmed');
    const pending = orders.filter((o) => o.status === 'pending_payment');
    const needsReview = orders.filter((o) => o.status === 'needs_review');
    const expired = orders.filter((o) => o.status === 'expired');

    const salesUsd = confirmed
      .filter((o) => o.currency === 'USD')
      .reduce((s, o) => s + o.amountDue, 0);
    const salesCdf = confirmed
      .filter((o) => o.currency === 'CDF')
      .reduce((s, o) => s + o.amountDue, 0);

    const receivedUsd = confirmed
      .filter((o) => o.currency === 'USD')
      .reduce((s, o) => s + (o.amountReceived ?? o.amountDue), 0);
    const receivedCdf = confirmed
      .filter((o) => o.currency === 'CDF')
      .reduce((s, o) => s + (o.amountReceived ?? o.amountDue), 0);

    const booksMap = new Map<string, number>();
    let totalBooksSold = 0;
    for (const o of confirmed) {
      for (const item of o.items) {
        totalBooksSold += 1;
        booksMap.set(item.title, (booksMap.get(item.title) || 0) + 1);
      }
    }

    const totalCreditsUsd = users.reduce((s, u) => s + (u.creditUsd || 0), 0);
    const totalCreditsCdf = users.reduce((s, u) => s + (u.creditCdf || 0), 0);
    const surplusOrders = orders.filter((o) => o.surplusAmount > 0);
    const pendingRefunds = orders.filter((o) => o.refundStatus === 'pending');
    const completedRefunds = orders.filter((o) => o.refundStatus === 'completed');

    return {
      confirmed,
      pending,
      needsReview,
      expired,
      salesUsd,
      salesCdf,
      receivedUsd,
      receivedCdf,
      totalBooksSold,
      booksList: Array.from(booksMap.entries()),
      totalCreditsUsd,
      totalCreditsCdf,
      surplusOrders,
      pendingRefunds,
      completedRefunds,
    };
  }, [orders, users]);

  const filteredAdminOrders = useMemo(() => {
    if (orderFilter === 'all') return orders;
    if (orderFilter === 'confirmed') return orders.filter((o) => o.status === 'confirmed');
    if (orderFilter === 'expired') return orders.filter((o) => o.status === 'expired');
    return orders.filter((o) => o.status === 'pending_payment' || o.status === 'needs_review');
  }, [orders, orderFilter]);

  const buildDailyReport = (): DailyReportRecord => {
    const lubDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lubumbashi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const titlesLines = metrics.booksList.length
      ? metrics.booksList.map(([t, q]) => `- ${t}: ${q}`).join('\n')
      : '- Aucun livre vendu';

    const creditsLines = users
      .filter((u) => (u.creditCdf || 0) > 0 || (u.creditUsd || 0) > 0)
      .map(
        (u) =>
          `- ${u.phone || u.email}: ${formatMoney(u.creditCdf || 0, 'CDF')} | ${formatMoney(u.creditUsd || 0, 'USD')}`,
      )
      .join('\n');

    const surplusLines = metrics.surplusOrders
      .map(
        (o) =>
          `- ${o.payerPhone} (${o.id}): ${formatMoney(o.surplusAmount, o.currency)} [${o.surplusChoice}]`,
      )
      .join('\n');

    const summaryText = [
      `LIBRAIRIE KŒUR — RAPPORT QUOTIDIEN (${lubDate} · 18h Lubumbashi)`,
      `A. RESUME FINANCIER`,
      `Ventes CDF: ${formatMoney(metrics.salesCdf, 'CDF')} | Reçu CDF: ${formatMoney(metrics.receivedCdf, 'CDF')}`,
      `Ventes USD: ${formatMoney(metrics.salesUsd, 'USD')} | Reçu USD: ${formatMoney(metrics.receivedUsd, 'USD')}`,
      `Commandes totales: ${orders.length} (confirmées: ${metrics.confirmed.length}, attente: ${metrics.pending.length}, expirées: ${metrics.expired.length})`,
      `B. ACTIVITE COMMERCIALE`,
      `Livres vendus: ${metrics.totalBooksSold}`,
      titlesLines,
      `Crédits clients:\n${creditsLines || '- Aucun'}`,
      `Surplus enregistrés:\n${surplusLines || '- Aucun'}`,
      `Remboursements à effectuer: ${metrics.pendingRefunds.length} | Effectués: ${metrics.completedRefunds.length}`,
    ].join('\n');

    return {
      reportDate: lubDate,
      totalOrders: orders.length,
      totalBooksSold: metrics.totalBooksSold,
      salesUsd: metrics.salesUsd,
      salesCdf: metrics.salesCdf,
      receivedUsd: metrics.receivedUsd,
      receivedCdf: metrics.receivedCdf,
      summaryText,
      dispatchStatus: 'pending',
    };
  };

  const handleDispatchDailyReport = async () => {
    const report = buildDailyReport();
    try {
      const res = await fetch('/api/macrodroid/send-daily-report', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LibrairieKoeur',
        },
        body: JSON.stringify({
          reportDate: report.reportDate,
        }),
      });
      if (res.status === 401) {
        onSessionExpired?.();
        return;
      }
      const data = (await res.json()) as { status?: string; message?: string; error?: string };
      await onSaveReport({
        ...report,
        dispatchStatus:
          data.status === 'sms_sent' || data.status === 'sent'
            ? 'sent'
            : data.status === 'webhook_dispatched'
              ? 'queued'
              : 'pending',
      });
      onNotify(data.message || data.error || 'Rapport quotidien enregistré.');
      void fetchIntegrationStatus();
    } catch {
      onNotify('Impossible d’envoyer le rapport pour le moment.');
    }
  };

  const handleManualClassify = async (
    cnf: InboundConfirmation,
    newStatus: Exclude<ConfirmationStatus, 'pending' | 'duplicate'>,
    note: string,
  ) => {
    const res = await fetch('/api/admin/reconcile-confirmation', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LibrairieKoeur',
      },
      body: JSON.stringify({
        confirmationId: cnf.id,
        newStatus,
        note,
      }),
    });
    if (res.status === 401) {
      onSessionExpired?.();
      return;
    }
    if (res.ok) {
      onNotify(`Confirmation ${cnf.transactionRef} classée : ${newStatus}.`);
      void fetchIntegrationStatus();
    } else {
      onNotify('Impossible de mettre à jour le statut de cette confirmation.');
    }
  };

  const handleReconcileInbound = async (cnf: InboundConfirmation) => {
    const candidates = orders.filter((o) => {
      if (o.status !== 'pending_payment' && o.status !== 'needs_review') return false;
      if (o.currency !== cnf.currency) return false;
      if (cnf.currency === 'USD') {
        return normalizeName(o.payerName || '') === normalizeName(cnf.payerName || '');
      }
      return Boolean(cnf.payerPhone && o.payerPhone === cnf.payerPhone);
    });

    if (candidates.length !== 1) {
      onNotify(
        `Rapprochement incertain (${candidates.length} correspondance(s)). Vérifiez manuellement dans l’onglet Commandes.`,
      );
      return;
    }
    const target = candidates[0];
    if (Date.now() > target.expiresAtMs && target.status === 'pending_payment') {
      onNotify('Commande expirée (> 20 min) : validation automatique bloquée.');
      return;
    }
    if (cnf.amountReceived < target.amountDue) {
      onNotify('Montant reçu inférieur au montant dû : validation automatique bloquée.');
      return;
    }
    await onConfirmPayment({
      order: target,
      transactionRef: cnf.transactionRef,
      amountReceived: cnf.amountReceived,
    });
    const res = await fetch('/api/admin/reconcile-confirmation', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LibrairieKoeur',
      },
      body: JSON.stringify({
        confirmationId: cnf.id,
        newStatus: 'matched',
        matchedOrderId: target.id,
        note: `Rapprochement validé par l’admin sur la commande ${target.id}.`,
      }),
    });
    if (res.status === 401) {
      onSessionExpired?.();
      return;
    }
    void fetchIntegrationStatus();
  };

  const handleRetryOutbox = async () => {
    const res = await fetch('/api/admin/retry-outbox', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'LibrairieKoeur' },
    });
    if (res.status === 401) {
      onSessionExpired?.();
      return;
    }
    const data = (await res.json()) as { retried: number; succeeded: number };
    onNotify(`Nouvelles tentatives : ${data.succeeded}/${data.retried} réussie(s).`);
    void fetchIntegrationStatus();
  };

  const handleSaveSettingsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const prefixes = prefixesText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^0\d{2}$/.test(s));
    const senders = sendersText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rate = Number(usdToCdfRate);
    if (!/^0\d{9}$/.test(beneficiaryPhone.trim()) || !prefixes.length || !senders.length || !rate) {
      onNotify('Vérifiez le numéro bénéficiaire (10 chiffres), les préfixes et le taux.');
      return;
    }
    await onSavePublicConfig({
      beneficiaryName: beneficiaryName.trim(),
      beneficiaryPhone: beneficiaryPhone.trim(),
      usdToCdfRate: rate,
      supportedPrefixes: prefixes,
      trustedSmsSenders: senders,
    });
  };

  const adminTabs: Array<{ id: AdminTab; label: string; shortLabel: string }> = [
    { id: 'overview', label: 'Synthèse', shortLabel: 'Stats' },
    { id: 'orders', label: `Commandes (${orders.length})`, shortLabel: `Cmd(${orders.length})` },
    { id: 'catalog', label: `Livres (${BOOKS.length})`, shortLabel: 'Livre' },
    { id: 'macrodroid', label: 'MacroDroid & SMS', shortLabel: 'SMS' },
    { id: 'reports', label: 'Rapport 18h', shortLabel: '18h' },
    { id: 'settings', label: 'Configuration', shortLabel: 'Config' },
  ];

  return (
    <section className="mx-auto flex h-dvh md:h-auto w-full max-w-[1280px] flex-col px-2.5 sm:px-6 lg:px-8 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:py-8">
      {/* Compact pinned header + 6-column zero-scroll tab bar */}
      <div className="shrink-0 space-y-2 border-b border-line pb-2 sm:pb-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-editorial text-lg sm:text-3xl font-bold text-ink leading-tight truncate">
              Administration
            </h1>
            <p className="hidden sm:block text-xs text-ink-muted">
              Espace privé · Librairie Kœur
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void fetchIntegrationStatus()}
              className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-ink hover:border-ink min-h-[32px] shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingIntegration ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Actualiser</span>
            </button>
            {onAdminLogout && (
              <button
                type="button"
                onClick={onAdminLogout}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-danger-border bg-danger-soft px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-danger hover:opacity-90 min-h-[32px] shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Déconnexion</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-6 sm:flex sm:flex-wrap gap-1 sm:gap-1.5">
          {adminTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`cursor-pointer rounded-md px-1 sm:px-3.5 py-1.5 sm:py-2 text-[10px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[32px] sm:min-h-[38px] text-center truncate ${
                tab === item.id
                  ? 'bg-ink text-white'
                  : 'border border-line bg-surface text-ink-muted hover:text-ink'
              }`}
            >
              <span className="sm:hidden">{item.shortLabel}</span>
              <span className="hidden sm:inline">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Bounded tab body */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-2.5 sm:pt-5 space-y-2.5">
        {firestoreAdminBanner}
        {/* Overview Tab — zero scroll on 320x568 */}
        {tab === 'overview' && (
          <div className="space-y-2.5 sm:space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4">
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 min-w-0">
                <p className="text-[10px] sm:text-xs text-ink-subtle">Encaissé CDF</p>
                <p className="mt-1 font-editorial text-lg sm:text-2xl font-bold text-ink tabular-nums break-words leading-tight">
                  {formatMoney(metrics.receivedCdf, 'CDF')}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 min-w-0">
                <p className="text-[10px] sm:text-xs text-ink-subtle">Encaissé USD</p>
                <p className="mt-1 font-editorial text-lg sm:text-2xl font-bold text-ink tabular-nums break-words leading-tight">
                  {formatMoney(metrics.receivedUsd, 'USD')}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 min-w-0">
                <p className="text-[10px] sm:text-xs text-ink-subtle">Livres vendus</p>
                <p className="mt-1 font-editorial text-lg sm:text-2xl font-bold text-ink tabular-nums leading-tight">
                  {metrics.totalBooksSold}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 min-w-0">
                <p className="text-[10px] sm:text-xs text-ink-subtle">Attente / Expirées</p>
                <p className="mt-1 font-editorial text-lg sm:text-2xl font-bold text-ink tabular-nums leading-tight">
                  {metrics.pending.length + metrics.needsReview.length} / {metrics.expired.length}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-4 text-xs">
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 flex sm:block items-center justify-between gap-2">
                <p className="font-semibold text-ink">Crédits clients</p>
                <p className="text-ink-muted tabular-nums sm:mt-1.5 text-[11px] sm:text-xs">
                  {formatMoney(metrics.totalCreditsCdf, 'CDF')} ·{' '}
                  {formatMoney(metrics.totalCreditsUsd, 'USD')}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 flex sm:block items-center justify-between gap-2">
                <p className="font-semibold text-ink">Surplus détectés</p>
                <p className="text-ink-muted tabular-nums sm:mt-1.5">
                  {metrics.surplusOrders.length} commande(s)
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 flex sm:block items-center justify-between gap-2">
                <p className="font-semibold text-ink">Remboursements</p>
                <p className="text-ink-muted tabular-nums sm:mt-1.5">
                  Att. {metrics.pendingRefunds.length} · Fait {metrics.completedRefunds.length}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTab('orders')}
                className="cursor-pointer rounded-xl bg-cobalt px-3 py-2.5 text-xs font-semibold text-white hover:bg-cobalt-hover min-h-[40px]"
              >
                Gérer les paiements ({metrics.pending.length + metrics.needsReview.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('reports')}
                className="cursor-pointer rounded-xl border border-line bg-surface px-3 py-2.5 text-xs font-semibold text-navy hover:border-cobalt min-h-[40px]"
              >
                Rapport quotidien 18h
              </button>
            </div>
          </div>
        )}

        {/* Orders / Payments Tab */}
        {tab === 'orders' && (
          <div className="space-y-2.5 sm:space-y-4">
            <div className="grid grid-cols-4 sm:flex gap-1.5">
              {(
                [
                  ['pending', 'Attente'],
                  ['confirmed', 'Validées'],
                  ['expired', 'Expirées'],
                  ['all', 'Toutes'],
                ] as Array<[AdminOrderFilter, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setOrderFilter(id)}
                  className={`cursor-pointer rounded-lg px-2 sm:px-3 py-1.5 text-[11px] font-semibold min-h-[32px] ${
                    orderFilter === id
                      ? 'bg-navy text-white'
                      : 'border border-line bg-surface text-ink-muted hover:text-navy'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredAdminOrders.length === 0 ? (
              <p className="rounded-xl border border-line bg-surface p-5 text-center text-xs text-ink-muted">
                Aucune commande dans ce filtre.
              </p>
            ) : (
              <div className="space-y-2">
                {filteredAdminOrders.map((order) => {
                  const isOpen = expandedOrderId === order.id;
                  const canConfirm = order.status !== 'confirmed' && order.status !== 'expired';
                  return (
                    <div
                      key={order.id}
                      className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-bold text-ink tabular-nums break-all">
                            {order.id} · {order.payerPhone}
                          </p>
                          <p className="text-[11px] text-ink-muted truncate">
                            {order.userName}
                            {order.payerName ? ` · ${order.payerName}` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <p className="text-xs sm:text-sm font-extrabold text-navy">
                            {formatMoney(order.amountDue, order.currency)}
                          </p>
                          <p className="text-[10px] font-semibold text-ink-subtle">
                            {order.status}
                          </p>
                        </div>
                      </div>

                      {(canConfirm || order.refundStatus === 'pending') && (
                        <button
                          type="button"
                          onClick={() => setExpandedOrderId(isOpen ? null : order.id)}
                          className="w-full sm:w-auto cursor-pointer rounded-lg border border-cobalt-border bg-cobalt-soft px-3 py-1.5 text-[11px] font-semibold text-cobalt min-h-[32px]"
                        >
                          {isOpen
                            ? 'Masquer le formulaire'
                            : canConfirm
                              ? 'Traiter / Confirmer le paiement'
                              : 'Clôturer le remboursement'}
                        </button>
                      )}

                      {isOpen && canConfirm && (
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 pt-1 border-t border-line">
                          <input
                            type="text"
                            placeholder="Réf. tx (CI26...)"
                            value={txRefMap[order.id] || ''}
                            onChange={(e) =>
                              setTxRefMap((p) => ({ ...p, [order.id]: e.target.value }))
                            }
                            className="col-span-2 lg:col-span-1 w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-xs text-ink min-h-[36px]"
                          />
                          <input
                            type="number"
                            step="any"
                            placeholder={`Reçu (${order.currency})`}
                            value={amountMap[order.id] ?? String(order.amountDue)}
                            onChange={(e) =>
                              setAmountMap((p) => ({ ...p, [order.id]: e.target.value }))
                            }
                            className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-xs text-ink tabular-nums min-h-[36px]"
                          />
                          <input
                            type="number"
                            step="any"
                            placeholder="Frais (opt.)"
                            value={feeMap[order.id] || ''}
                            onChange={(e) =>
                              setFeeMap((p) => ({ ...p, [order.id]: e.target.value }))
                            }
                            className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-xs text-ink tabular-nums min-h-[36px]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              onConfirmPayment({
                                order,
                                transactionRef:
                                  (txRefMap[order.id] || '').trim() || `MAN_${Date.now()}`,
                                amountReceived: Number(amountMap[order.id] ?? order.amountDue),
                                transferFee: Number(feeMap[order.id] || 0),
                              })
                            }
                            className="col-span-2 lg:col-span-1 w-full cursor-pointer rounded-lg bg-cobalt px-3 py-1.5 text-xs font-semibold text-white hover:bg-cobalt-hover min-h-[36px]"
                          >
                            Confirmer le paiement
                          </button>
                        </div>
                      )}

                      {isOpen && order.refundStatus === 'pending' && (
                        <div className="flex flex-wrap items-center gap-2 text-xs border-t border-line pt-2">
                          <span className="text-ink-muted">
                            Surplus : {formatMoney(order.surplusAmount, order.currency)}
                          </span>
                          <input
                            type="number"
                            step="any"
                            placeholder="Frais"
                            value={feeMap[order.id] ?? String(order.transferFee || 0)}
                            onChange={(e) =>
                              setFeeMap((p) => ({ ...p, [order.id]: e.target.value }))
                            }
                            className="w-24 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-xs tabular-nums min-h-[34px]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              onMarkRefundCompleted(
                                order,
                                Number(feeMap[order.id] ?? order.transferFee ?? 0),
                              )
                            }
                            className="cursor-pointer rounded-lg bg-ink px-3 py-1.5 font-semibold text-white hover:bg-cobalt min-h-[34px]"
                          >
                            Marquer remboursé
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Catalog / Books Tab — compact overview of official catalog */}
        {tab === 'catalog' && (
          <div className="space-y-2.5">
            {BOOKS.map((book) => (
              <div
                key={book.id}
                className="rounded-xl border border-line bg-surface p-3 sm:p-5 flex gap-3 items-start"
              >
                <img
                  src={book.imageUrl}
                  alt={book.title}
                  className="w-16 sm:w-20 aspect-[3/4] object-contain rounded-lg border border-line bg-[#F8FAFC] shrink-0"
                />
                <div className="min-w-0 flex-1 space-y-1 text-xs">
                  <p className="text-[10px] font-bold uppercase text-cobalt">
                    {book.category} · Officiel
                  </p>
                  <h2 className="font-editorial text-lg sm:text-xl font-bold text-navy leading-tight">
                    {book.title}
                  </h2>
                  <p className="text-ink-muted">{book.author}</p>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-1.5 border-t border-line tabular-nums">
                    <span>
                      Prix CDF : <strong className="text-navy">{formatMoney(book.priceCdf, 'CDF')}</strong>
                    </span>
                    <span>
                      Pages : <strong className="text-navy">{book.pages}</strong>
                    </span>
                    <span className="col-span-2 truncate">
                      ISBN : <strong className="text-navy">{book.isbn}</strong>
                    </span>
                    <span className="col-span-2 text-success font-semibold">
                      PDF protégé : {book.hasAttachedPdf ? 'Configuré' : 'Absent'}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* MacroDroid Tab — split into 4 zero-scroll sub-tabs */}
        {tab === 'macrodroid' && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  ['status', 'État'],
                  ['inbound', `Reçus (${integration?.inboundConfirmations.length || 0})`],
                  ['audit', 'Audit'],
                  ['outbox', 'File SMS'],
                ] as Array<[MacroSubTab, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMacroSubTab(id)}
                  className={`cursor-pointer rounded-lg px-1.5 py-1.5 text-[10px] sm:text-xs font-semibold min-h-[32px] truncate ${
                    macroSubTab === id
                      ? 'bg-navy text-white'
                      : 'border border-line bg-surface text-ink-muted hover:text-navy'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {macroSubTab === 'status' && (
              <div className="rounded-xl border border-line bg-surface p-3 sm:p-5 space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] sm:text-xs">
                  {[
                    ['SMS clients', false, 'Désactivé (intégré)'],
                    ['Macro 2 (18h)', integration?.configured.macro2DailyReportWebhook, ''],
                    ['Secret webhook', integration?.configured.macrodroidSecret, ''],
                    [
                      'Secret PDF',
                      integration?.configured.downloadTokenSecret,
                      integration?.configured.downloadTokenSecret ? 'Stable' : 'Éphémère',
                    ],
                    ['APP_PUBLIC_URL', integration?.configured.publicUrl, ''],
                    [
                      `Admins (${integration?.configured.adminPhonesCount || 0}/2)`,
                      (integration?.configured.adminPhonesCount || 0) >= 1,
                      '',
                    ],
                  ].map(([label, ok, detail]) => (
                    <div key={String(label)} className="rounded-lg border border-line bg-paper p-2">
                      <p className="font-semibold text-ink truncate">{label}</p>
                      <p className={`text-[10px] sm:text-[11px] truncate ${ok ? 'text-cobalt font-medium' : 'text-ink-subtle'}`}>
                        {detail || (ok ? 'Configuré' : 'À définir')}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="border-t border-line pt-2 text-[10px] sm:text-xs text-ink-muted space-y-0.5 tabular-nums">
                  <p className="truncate">
                    Lubumbashi : <strong className="text-ink">{integration?.lubumbashiNow || '—'}</strong>
                  </p>
                  <p className="truncate">
                    Journal : {integration?.storeStats?.confirmationsCount || 0} SMS ·{' '}
                    {integration?.storeStats?.processedRefsCount || 0} réf. ·{' '}
                    {integration?.storeStats?.auditLogsCount || 0} logs
                  </p>
                </div>
              </div>
            )}

            {macroSubTab === 'inbound' && (
              <div className="rounded-xl border border-line bg-surface p-3 sm:p-5 space-y-2.5">
                {!integration?.inboundConfirmations.length ? (
                  <p className="text-xs text-ink-muted">
                    Aucune confirmation reçue via <code>/api/macrodroid/confirm</code>.
                  </p>
                ) : (
                  <div className="divide-y divide-line">
                    {integration.inboundConfirmations.map((cnf) => (
                      <div key={cnf.id} className="py-2.5 space-y-1.5 text-xs">
                        <p className="font-semibold text-ink tabular-nums break-words">
                          {cnf.transactionRef} · {formatMoney(cnf.amountReceived, cnf.currency)}
                        </p>
                        <p className="text-[11px] text-ink-muted break-words line-clamp-2">
                          {cnf.rawSms}
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="text-[10px] text-ink-subtle">
                            {cnf.reconciliationStatus || 'pending'} · {cnf.senderVerified || 'missing'}
                          </span>
                          {cnf.reconciliationStatus === 'matched' ? (
                            <span className="text-[11px] text-cobalt font-semibold">Validé</span>
                          ) : (
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleReconcileInbound(cnf)}
                                className="cursor-pointer rounded bg-cobalt px-2.5 py-1 text-[10px] font-semibold text-white"
                              >
                                Rapprocher
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleManualClassify(
                                    cnf,
                                    'unexpected',
                                    'Classé manuellement comme transfert personnel/inattendu (hors ventes).',
                                  )
                                }
                                className="cursor-pointer rounded border border-line px-2 py-1 text-[10px] font-medium text-ink"
                              >
                                Inattendu
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleManualClassify(
                                    cnf,
                                    'rejected',
                                    'Rejeté manuellement après contrôle administrateur.',
                                  )
                                }
                                className="cursor-pointer rounded border border-line px-2 py-1 text-[10px] font-medium text-[#8B2626]"
                              >
                                Rejeter
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {macroSubTab === 'audit' && (
              <div className="rounded-xl border border-line bg-surface p-3 sm:p-5">
                {!integration?.auditLogs?.length ? (
                  <p className="text-xs text-ink-muted">Aucune entrée d’audit.</p>
                ) : (
                  <div className="divide-y divide-line text-[11px]">
                    {integration.auditLogs.slice(0, 20).map((log) => (
                      <div key={log.id} className="py-2 flex justify-between gap-2">
                        <div className="min-w-0 break-words">
                          <p className="font-semibold text-ink">
                            {log.action}
                            {log.transactionRef ? ` · ${log.transactionRef}` : ''}
                            {log.newStatus ? ` → ${log.newStatus}` : ''}
                          </p>
                          <p className="text-ink-muted">{log.note}</p>
                        </div>
                        <span className="text-ink-subtle tabular-nums shrink-0">
                          {log.at.slice(11, 19)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {macroSubTab === 'outbox' && (
              <div className="rounded-xl border border-line bg-surface p-3 sm:p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-ink">File d’envoi SMS</p>
                  <button
                    type="button"
                    onClick={() => void handleRetryOutbox()}
                    className="cursor-pointer rounded-lg border border-line px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-ink min-h-[30px]"
                  >
                    Relancer
                  </button>
                </div>
                {!integration?.outboundJobs.length ? (
                  <p className="text-xs text-ink-muted">Aucun envoi en file.</p>
                ) : (
                  <div className="divide-y divide-line text-[11px]">
                    {integration.outboundJobs.map((job) => (
                      <div key={job.id} className="py-2 flex justify-between gap-2">
                        <div className="min-w-0 break-words">
                          <p className="font-semibold text-ink">
                            {job.eventType} · {job.status} ({job.attempts})
                          </p>
                          {job.target === 'daily_report' && job.diagnostics && (
                            <p className="text-[10px] text-ink-muted tabular-nums">
                              Confirmées : {job.diagnostics.sentTasksCount ?? 0}/
                              {job.diagnostics.totalTasksCount ?? job.diagnostics.smsPartsCount ?? 0}
                            </p>
                          )}
                          {job.lastError && (
                            <p className="text-[#b91c1c]">{job.lastError}</p>
                          )}
                        </div>
                        <span className="text-ink-subtle tabular-nums shrink-0">
                          {job.createdAt.slice(11, 19)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Daily Reports Tab */}
        {tab === 'reports' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="grid grid-cols-2 gap-1 flex-1 max-w-[200px]">
                <button
                  type="button"
                  onClick={() => setReportSubTab('preview')}
                  className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-semibold min-h-[34px] ${
                    reportSubTab === 'preview'
                      ? 'bg-navy text-white'
                      : 'border border-line bg-surface text-ink-muted'
                  }`}
                >
                  Aperçu
                </button>
                <button
                  type="button"
                  onClick={() => setReportSubTab('archives')}
                  className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-semibold min-h-[34px] ${
                    reportSubTab === 'archives'
                      ? 'bg-navy text-white'
                      : 'border border-line bg-surface text-ink-muted'
                  }`}
                >
                  Archives ({reports.length})
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleDispatchDailyReport()}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-cobalt px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white hover:bg-cobalt-hover whitespace-nowrap min-h-[34px] shrink-0"
              >
                <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Envoyer 18h</span>
              </button>
            </div>

            {reportSubTab === 'preview' ? (
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-4 space-y-2">
                <p className="text-[11px] text-ink-muted">
                  Contrat : <code>librairie_koeur_rapport</code> (CDF puis USD)
                </p>
                <pre className="max-h-[280px] sm:max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-paper p-2.5 text-[10px] sm:text-xs text-ink leading-snug font-mono">
                  {buildDailyReport().summaryText}
                </pre>
              </div>
            ) : (
              <div className="rounded-xl border border-line bg-surface p-3 sm:p-5">
                {reports.length === 0 ? (
                  <p className="text-xs text-ink-muted">Aucun rapport archivé.</p>
                ) : (
                  <div className="divide-y divide-line text-xs">
                    {reports.map((r) => (
                      <div key={r.reportDate} className="py-2.5 flex justify-between gap-2 tabular-nums">
                        <span className="font-medium text-ink truncate">
                          {r.reportDate} · {formatMoney(r.salesCdf, 'CDF')} |{' '}
                          {formatMoney(r.salesUsd, 'USD')}
                        </span>
                        <span className="text-ink-subtle shrink-0">{r.dispatchStatus}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Configurable Settings Tab — fits 320x568 without scroll */}
        {tab === 'settings' && (
          <form
            onSubmit={(e) => void handleSaveSettingsSubmit(e)}
            className="max-w-2xl rounded-xl border border-line bg-surface p-3 sm:p-5 space-y-2.5 sm:space-y-3.5"
          >
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] sm:text-xs font-semibold text-ink mb-1">
                  Bénéficiaire
                </label>
                <input
                  type="text"
                  value={beneficiaryName}
                  onChange={(e) => setBeneficiaryName(e.target.value)}
                  className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-sm text-ink min-h-[38px]"
                />
              </div>
              <div>
                <label className="block text-[10px] sm:text-xs font-semibold text-ink mb-1">
                  Numéro (10 chiffres)
                </label>
                <input
                  type="text"
                  maxLength={10}
                  value={beneficiaryPhone}
                  onChange={(e) => setBeneficiaryPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-sm text-ink tabular-nums min-h-[38px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] sm:text-xs font-semibold text-ink mb-1">
                  Taux (1 USD en CDF)
                </label>
                <input
                  type="number"
                  value={usdToCdfRate}
                  onChange={(e) => setUsdToCdfRate(e.target.value)}
                  className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-sm text-ink tabular-nums min-h-[38px]"
                />
              </div>
              <div>
                <label className="block text-[10px] sm:text-xs font-semibold text-ink mb-1">
                  Expéditeurs SMS (436)
                </label>
                <input
                  type="text"
                  value={sendersText}
                  onChange={(e) => setSendersText(e.target.value)}
                  className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-sm text-ink tabular-nums min-h-[38px]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] sm:text-xs font-semibold text-ink mb-1">
                Préfixes pris en charge (virgules)
              </label>
              <input
                type="text"
                value={prefixesText}
                onChange={(e) => setPrefixesText(e.target.value)}
                className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base sm:text-sm text-ink tabular-nums min-h-[38px]"
              />
            </div>

            <button
              type="submit"
              className="w-full sm:w-auto cursor-pointer rounded-xl bg-cobalt px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-cobalt-hover min-h-[40px]"
            >
              Enregistrer la configuration
            </button>
          </form>
        )}
      </div>
    </section>
  );
}
