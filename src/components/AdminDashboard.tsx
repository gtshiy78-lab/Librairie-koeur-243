import { RefreshCw, Send } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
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
}

type AdminTab = 'overview' | 'orders' | 'macrodroid' | 'reports' | 'settings';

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
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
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
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const res = await fetch('/api/admin/integration-status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setIntegration((await res.json()) as AdminIntegrationStatus);
      }
    } finally {
      setLoadingIntegration(false);
    }
  }, []);

  const syncOrdersToServer = useCallback(async () => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      await fetch('/api/admin/sync-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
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
    } catch {
      // Non-blocking mirror sync
    }
  }, [orders]);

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
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch('/api/macrodroid/send-daily-report', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token || ''}`,
        },
        body: JSON.stringify({
          reportDate: report.reportDate,
        }),
      });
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
    const token = await auth.currentUser?.getIdToken();
    const res = await fetch('/api/admin/reconcile-confirmation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify({
        confirmationId: cnf.id,
        newStatus,
        note,
      }),
    });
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
    const token = await auth.currentUser?.getIdToken();
    await fetch('/api/admin/reconcile-confirmation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify({
        confirmationId: cnf.id,
        newStatus: 'matched',
        matchedOrderId: target.id,
        note: `Rapprochement validé par l’admin sur la commande ${target.id}.`,
      }),
    });
    void fetchIntegrationStatus();
  };

  const handleRetryOutbox = async () => {
    const token = await auth.currentUser?.getIdToken();
    const res = await fetch('/api/admin/retry-outbox', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token || ''}` },
    });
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

  return (
    <section className="mx-auto max-w-[1280px] px-3.5 sm:px-6 lg:px-8 py-7 sm:py-10 lg:py-14">
      <div className="border-b border-line pb-4 sm:pb-5">
        <p className="text-xs font-medium text-ink-muted">Espace réservé</p>
        <h1 className="mt-1 font-editorial text-2xl sm:text-3xl lg:text-4xl font-semibold text-ink leading-tight">
          Administration — Librairie Kœur
        </h1>
      </div>

      {/* Tabs */}
      <div className="mt-5 sm:mt-6 flex items-center gap-1.5 overflow-x-auto border-b border-line pb-3.5 -mx-3.5 px-3.5 sm:mx-0 sm:px-0 sm:flex-wrap">
        {(
          [
            ['overview', 'Synthèse'],
            ['orders', `Commandes (${orders.length})`],
            ['macrodroid', 'MacroDroid & SMS'],
            ['reports', 'Rapport 18h'],
            ['settings', 'Configuration'],
          ] as Array<[AdminTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`cursor-pointer rounded-sm px-3.5 sm:px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
              tab === id
                ? 'bg-ink text-white'
                : 'border border-line bg-surface text-ink-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Overview Tab */}
      {tab === 'overview' && (
        <div className="mt-6 sm:mt-8 space-y-6 sm:space-y-8">
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-5">
            <div className="border border-line bg-surface p-4 sm:p-5 min-w-0">
              <p className="text-xs text-ink-subtle">Encaissé CDF</p>
              <p className="mt-2 font-editorial text-2xl sm:text-3xl font-semibold text-ink tabular-nums break-words">
                {formatMoney(metrics.receivedCdf, 'CDF')}
              </p>
            </div>
            <div className="border border-line bg-surface p-4 sm:p-5 min-w-0">
              <p className="text-xs text-ink-subtle">Encaissé USD</p>
              <p className="mt-2 font-editorial text-2xl sm:text-3xl font-semibold text-ink tabular-nums break-words">
                {formatMoney(metrics.receivedUsd, 'USD')}
              </p>
            </div>
            <div className="border border-line bg-surface p-4 sm:p-5 min-w-0">
              <p className="text-xs text-ink-subtle">Livres vendus</p>
              <p className="mt-2 font-editorial text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                {metrics.totalBooksSold}
              </p>
            </div>
            <div className="border border-line bg-surface p-4 sm:p-5 min-w-0">
              <p className="text-xs text-ink-subtle">En attente / Expirées</p>
              <p className="mt-2 font-editorial text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                {metrics.pending.length} / {metrics.expired.length}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="border border-line bg-surface p-5 text-sm">
              <p className="font-medium text-ink">Crédits clients disponibles</p>
              <p className="mt-2 text-ink-muted tabular-nums">
                CDF : {formatMoney(metrics.totalCreditsCdf, 'CDF')}
              </p>
              <p className="text-ink-muted tabular-nums">
                USD : {formatMoney(metrics.totalCreditsUsd, 'USD')}
              </p>
            </div>
            <div className="border border-line bg-surface p-5 text-sm">
              <p className="font-medium text-ink">Surplus enregistrés</p>
              <p className="mt-2 text-ink-muted tabular-nums">
                {metrics.surplusOrders.length} commande(s) avec surplus
              </p>
            </div>
            <div className="border border-line bg-surface p-5 text-sm">
              <p className="font-medium text-ink">Remboursements</p>
              <p className="mt-2 text-ink-muted tabular-nums">
                À effectuer : {metrics.pendingRefunds.length} · Effectués :{' '}
                {metrics.completedRefunds.length}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Orders Tab */}
      {tab === 'orders' && (
        <div className="mt-8 space-y-5">
          {orders.length === 0 ? (
            <p className="text-sm text-ink-muted">Aucune commande enregistrée.</p>
          ) : (
            orders.map((order) => (
              <div key={order.id} className="border border-line bg-surface p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-line pb-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink tabular-nums break-words">
                      <span className="break-all">{order.id}</span> · {order.userName} ({order.userEmail})
                    </p>
                    <p className="text-xs text-ink-muted tabular-nums break-words mt-0.5">
                      Tél : {order.payerPhone}
                      {order.payerName ? ` · Titulaire USD : ${order.payerName}` : ''} · Devise :{' '}
                      {order.currency}
                    </p>
                  </div>
                  <div className="text-sm font-semibold text-ink tabular-nums shrink-0">
                    {formatMoney(order.amountDue, order.currency)} · {order.status}
                  </div>
                </div>

                {order.status !== 'confirmed' && order.status !== 'expired' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <input
                      type="text"
                      placeholder="Réf. transaction (ex. CI26...)"
                      value={txRefMap[order.id] || ''}
                      onChange={(e) =>
                        setTxRefMap((p) => ({ ...p, [order.id]: e.target.value }))
                      }
                      className="w-full rounded-sm border border-line bg-paper px-3 py-2 text-base sm:text-xs text-ink min-h-[42px]"
                    />
                    <input
                      type="number"
                      step="any"
                      placeholder={`Montant reçu (${order.currency})`}
                      value={amountMap[order.id] ?? String(order.amountDue)}
                      onChange={(e) =>
                        setAmountMap((p) => ({ ...p, [order.id]: e.target.value }))
                      }
                      className="w-full rounded-sm border border-line bg-paper px-3 py-2 text-base sm:text-xs text-ink tabular-nums min-h-[42px]"
                    />
                    <input
                      type="number"
                      step="any"
                      placeholder="Frais transfert (optionnel)"
                      value={feeMap[order.id] || ''}
                      onChange={(e) =>
                        setFeeMap((p) => ({ ...p, [order.id]: e.target.value }))
                      }
                      className="w-full rounded-sm border border-line bg-paper px-3 py-2 text-base sm:text-xs text-ink tabular-nums min-h-[42px]"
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
                      className="w-full cursor-pointer rounded-sm bg-cobalt px-3 py-2 text-xs font-medium text-white hover:bg-cobalt-hover min-h-[42px]"
                    >
                      Confirmer le paiement
                    </button>
                  </div>
                )}

                {order.refundStatus === 'pending' && (
                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 text-xs">
                    <span className="text-ink-muted">
                      Remboursement en attente (surplus :{' '}
                      {formatMoney(order.surplusAmount, order.currency)})
                    </span>
                    <input
                      type="number"
                      step="any"
                      placeholder="Frais transfert"
                      value={feeMap[order.id] ?? String(order.transferFee || 0)}
                      onChange={(e) =>
                        setFeeMap((p) => ({ ...p, [order.id]: e.target.value }))
                      }
                      className="w-full sm:w-36 rounded-sm border border-line bg-paper px-3 py-2 text-base sm:text-xs tabular-nums min-h-[40px]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onMarkRefundCompleted(
                          order,
                          Number(feeMap[order.id] ?? order.transferFee ?? 0),
                        )
                      }
                      className="w-full sm:w-auto cursor-pointer rounded-sm bg-ink px-3.5 py-2 font-medium text-white hover:bg-cobalt min-h-[40px]"
                    >
                      Marquer remboursé
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* MacroDroid Tab */}
      {tab === 'macrodroid' && (
        <div className="mt-6 sm:mt-8 space-y-6 sm:space-y-8">
          <div className="border border-line bg-surface p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <div className="min-w-0">
                <h2 className="font-editorial text-xl sm:text-2xl font-semibold text-ink leading-tight">
                  État des intégrations MacroDroid
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Heure actuelle à Lubumbashi : {integration?.lubumbashiNow || '—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void fetchIntegrationStatus()}
                className="inline-flex w-full sm:w-auto cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-line px-3.5 py-2 text-xs font-medium text-ink hover:border-ink min-h-[40px] shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingIntegration ? 'animate-spin' : ''}`} />
                <span>Actualiser</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              {[
                ['SMS clients (désactivé — écran intégré)', false, ''],
                ['Macro 2 (Rapport quotidien)', integration?.configured.macro2DailyReportWebhook, ''],
                [
                  'Secret x-macrodroid-secret',
                  integration?.configured.macrodroidSecret,
                  '',
                ],
                [
                  'Secret PDF DOWNLOAD_TOKEN_SECRET',
                  integration?.configured.downloadTokenSecret,
                  integration?.configured.downloadTokenSecret ? 'Stable après redémarrage' : 'Éphémère (à définir dans Secrets)',
                ],
                ['URL publique APP_PUBLIC_URL', integration?.configured.publicUrl, ''],
                [
                  `Numéros admin (${integration?.configured.adminPhonesCount || 0}/2)`,
                  (integration?.configured.adminPhonesCount || 0) >= 1,
                  (integration?.configured.adminPhonesCount || 0) === 1
                    ? 'Configuré (ADMIN_PHONE_2 facultatif)'
                    : '',
                ],
              ].map(([label, ok, detail]) => (
                <div key={String(label)} className="border border-line bg-paper p-3.5">
                  <p className="font-medium text-ink">{label}</p>
                  <p className={`mt-1 ${ok ? 'text-cobalt' : 'text-ink-subtle'}`}>
                    {detail || (ok ? 'Configuré' : 'À configurer dans Secrets')}
                  </p>
                </div>
              ))}
            </div>

            <div className="border-t border-line pt-4 text-xs text-ink-muted space-y-1 break-words">
              <p>
                Endpoint de confirmation prévu :{' '}
                <code className="text-ink font-medium break-all">
                  {integration?.confirmEndpointExpected || '/api/macrodroid/confirm'}
                </code>
              </p>
              <p>
                Événement rapport 18h :{' '}
                <code className="text-ink font-medium break-all">
                  {integration?.dailyReportWebhookEvent || 'librairie_koeur_rapport'}
                </code>
              </p>
              <p>
                Journal durable : {integration?.storeStats?.confirmationsCount || 0} SMS ·{' '}
                {integration?.storeStats?.processedRefsCount || 0} réf. anti-doublon ·{' '}
                {integration?.storeStats?.auditLogsCount || 0} entrées d&apos;audit
              </p>
            </div>
          </div>

          {/* Inbound confirmations */}
          <div className="border border-line bg-surface p-4 sm:p-6 space-y-4">
            <h3 className="font-editorial text-xl sm:text-2xl font-semibold text-ink">
              SMS Mobile Money reçus (Macro 3 &amp; 4)
            </h3>
            {!integration?.inboundConfirmations.length ? (
              <p className="text-sm text-ink-muted break-words">
                Aucune confirmation reçue via <code className="break-all">/api/macrodroid/confirm</code> pour le moment.
              </p>
            ) : (
              <div className="divide-y divide-line">
                {integration.inboundConfirmations.map((cnf) => (
                  <div
                    key={cnf.id}
                    className="py-4 flex flex-col lg:flex-row lg:items-start justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1 max-w-3xl min-w-0 break-words">
                      <p className="font-medium text-ink tabular-nums break-words">
                        {cnf.transactionRef} · {formatMoney(cnf.amountReceived, cnf.currency)} ·{' '}
                        {cnf.payerName || 'NOM NON EXTRAIT'}
                        {cnf.payerPhone ? ` (${cnf.payerPhone})` : ''}
                      </p>
                      <p className="text-ink-muted break-words">{cnf.rawSms}</p>
                      <p className="text-[11px] text-ink-subtle break-words">
                        Statut :{' '}
                        <strong className="text-ink">
                          {cnf.reconciliationStatus || 'pending'}
                        </strong>{' '}
                        · Émetteur SMS :{' '}
                        <strong className="text-ink">
                          {cnf.senderVerified || 'missing_sender'}
                          {cnf.senderNumber ? ` (${cnf.senderNumber})` : ''}
                        </strong>{' '}
                        · Format : {cnf.formatDetected}
                      </p>
                      {cnf.decisionReason && (
                        <p className="text-[11px] text-ink-muted">{cnf.decisionReason}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      {cnf.reconciliationStatus === 'matched' ? (
                        <span className="text-cobalt font-medium whitespace-nowrap py-1.5">
                          Rapproché &amp; validé
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleReconcileInbound(cnf)}
                            className="cursor-pointer rounded-sm bg-cobalt px-3 py-1.5 font-medium text-white hover:bg-cobalt-hover whitespace-nowrap"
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
                            className="cursor-pointer rounded-sm border border-line px-3 py-1.5 font-medium text-ink hover:border-ink whitespace-nowrap"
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
                            className="cursor-pointer rounded-sm border border-line px-3 py-1.5 font-medium text-[#8B2626] hover:border-[#8B2626] whitespace-nowrap"
                          >
                            Rejeter
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Audit Logs */}
          {Boolean(integration?.auditLogs?.length) && (
            <div className="border border-line bg-surface p-4 sm:p-6 space-y-4">
              <h3 className="font-editorial text-xl sm:text-2xl font-semibold text-ink">
                Historique d&apos;audit des rapprochements
              </h3>
              <div className="divide-y divide-line text-xs">
                {integration!.auditLogs!.slice(0, 20).map((log) => (
                  <div key={log.id} className="py-2.5 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4">
                    <div className="min-w-0 break-words">
                      <p className="font-medium text-ink break-words">
                        {log.action}
                        {log.transactionRef ? ` · ${log.transactionRef}` : ''}
                        {log.newStatus ? ` → ${log.newStatus}` : ''}
                      </p>
                      <p className="text-ink-muted mt-0.5 break-words">
                        {log.note} ({log.actor})
                      </p>
                    </div>
                    <span className="text-ink-subtle tabular-nums shrink-0">
                      {log.at.slice(11, 19)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Outbox Queue */}
          <div className="border border-line bg-surface p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <h3 className="font-editorial text-xl sm:text-2xl font-semibold text-ink">
                File d’envoi SMS sortants
              </h3>
              <button
                type="button"
                onClick={() => void handleRetryOutbox()}
                className="w-full sm:w-auto cursor-pointer rounded-sm border border-line px-3.5 py-2 text-xs font-medium text-ink hover:border-ink min-h-[40px]"
              >
                Relancer la file
              </button>
            </div>
            {!integration?.outboundJobs.length ? (
              <p className="text-sm text-ink-muted">Aucun envoi en file.</p>
            ) : (
              <div className="divide-y divide-line text-xs">
                {integration.outboundJobs.map((job) => {
                  const statusLabel =
                    job.target === 'daily_report'
                      ? job.status === 'sms_sent'
                        ? 'Action SMS confirmée (MacroDroid — livraison opérateur non prouvée)'
                        : job.status === 'webhook_dispatched'
                          ? `Transmis au webhook (${job.sentTasksCount ?? 0}/${job.totalTasksCount ?? job.smsPartsCount ?? 0} confirmé(s))`
                          : job.status === 'failed'
                            ? `Échec partiel ou total (${job.sentTasksCount ?? 0}/${job.totalTasksCount ?? job.smsPartsCount ?? 0} confirmé(s))`
                            : 'En file d’attente'
                      : job.status === 'sms_sent'
                        ? 'SMS envoyé (confirmé téléphone)'
                        : job.status === 'macrodroid_received'
                          ? 'Reçu par MacroDroid'
                          : job.status === 'webhook_dispatched'
                            ? 'Transmis au webhook (téléphone non confirmé)'
                            : job.status === 'sent'
                              ? 'Transmis (ancien statut)'
                              : job.status === 'failed'
                                ? 'Échec'
                                : 'En file d’attente';
                  const diag = job.diagnostics;
                  return (
                    <div key={job.id} className="py-3 flex flex-col sm:flex-row sm:justify-between gap-1.5 sm:gap-4">
                      <div className="min-w-0 break-words space-y-0.5">
                        <p className="font-medium text-ink break-words">
                          {job.eventType}
                          {job.orderId ? ` · ${job.orderId}` : ''} ·{' '}
                          <span
                            className={
                              job.status === 'sms_sent'
                                ? 'text-success font-semibold'
                                : job.status === 'failed'
                                  ? 'text-[#b91c1c] font-semibold'
                                  : 'text-cobalt font-semibold'
                            }
                          >
                            {statusLabel}
                          </span>{' '}
                          ({job.attempts} essai(s))
                        </p>
                        {diag && (
                          <p className="text-[11px] text-ink-muted break-words tabular-nums">
                            {job.target === 'daily_report' ? (
                              <>
                                Admins ({diag.adminPhonesCount ?? 0}) : {diag.maskedPhone} ·
                                Tâches SMS : {diag.sentTasksCount ?? 0}/{diag.totalTasksCount ?? diag.smsPartsCount ?? 0} confirmée(s)
                                {(diag.dispatchedTasksCount ?? 0) > 0 ? ` · ${diag.dispatchedTasksCount} en attente callback` : ''}
                                {(diag.failedTasksCount ?? 0) > 0 ? ` · ${diag.failedTasksCount} en échec` : ''} ·
                                smsText: {diag.hasSmsText ? `OK (${diag.smsTextLength} car.)` : 'ABSENT'}
                              </>
                            ) : (
                              <>
                                Tél : {diag.maskedPhone} · phone: {diag.hasPhone ? 'OK' : 'ABSENT'} ·
                                smsText: {diag.hasSmsText ? `OK (${diag.smsTextLength} car.)` : 'ABSENT'}
                              </>
                            )}
                            {diag.httpStatus !== undefined ? ` · HTTP ${diag.httpStatus}` : ''}
                            {diag.responsePreview ? ` · Réponse: "${diag.responsePreview}"` : ''}
                          </p>
                        )}
                        {job.target === 'daily_report' && Array.isArray(job.tasks) && job.tasks.length > 0 && (
                          <div className="pt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-ink-subtle tabular-nums">
                            {job.tasks.map((t) => (
                              <span key={t.messageId}>
                                {t.maskedPhone} [{t.messageIndex}/{t.totalMessages}]:{' '}
                                <span
                                  className={
                                    t.status === 'message_sent'
                                      ? 'text-success font-medium'
                                      : t.status === 'failed'
                                        ? 'text-[#b91c1c] font-medium'
                                        : 'text-cobalt'
                                  }
                                >
                                  {t.status}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                        {job.lastError && (
                          <p className="text-[#b91c1c] mt-0.5 break-words">{job.lastError}</p>
                        )}
                      </div>
                      <span className="text-ink-subtle tabular-nums shrink-0">
                        {job.createdAt.slice(11, 19)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Daily Reports Tab */}
      {tab === 'reports' && (
        <div className="mt-6 sm:mt-8 space-y-6">
          <div className="border border-line bg-surface p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <div className="min-w-0">
                <h2 className="font-editorial text-xl sm:text-2xl font-semibold text-ink leading-tight">
                  Rapport quotidien (18 h, heure de Lubumbashi)
                </h2>
                <p className="text-xs text-ink-muted mt-1 break-words">
                  Contrat webhook : <code className="break-all">librairie_koeur_rapport</code> — montants CDF puis USD
                  séparés, envoyés aux numéros administrateurs configurés (1 ou 2).
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleDispatchDailyReport()}
                className="inline-flex w-full sm:w-auto cursor-pointer items-center justify-center gap-2 rounded-sm bg-cobalt px-4 py-2.5 text-xs font-medium text-white hover:bg-cobalt-hover whitespace-nowrap min-h-[44px] shrink-0"
              >
                <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Générer et envoyer le rapport</span>
              </button>
            </div>

            <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words border border-line bg-paper p-3 sm:p-4 text-[11px] sm:text-xs text-ink leading-relaxed font-mono">
              {buildDailyReport().summaryText}
            </pre>
          </div>

          {reports.length > 0 && (
            <div className="border border-line bg-surface p-4 sm:p-6 space-y-3">
              <h3 className="font-editorial text-xl font-semibold text-ink">
                Rapports archivés
              </h3>
              <div className="divide-y divide-line text-xs">
                {reports.map((r) => (
                  <div key={r.reportDate} className="py-3 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4 tabular-nums">
                    <span className="font-medium text-ink break-words">
                      {r.reportDate} · {r.totalBooksSold} livre(s) ·{' '}
                      {formatMoney(r.salesCdf, 'CDF')} | {formatMoney(r.salesUsd, 'USD')}
                    </span>
                    <span className="text-ink-muted shrink-0">{r.dispatchStatus}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Configurable Settings Tab */}
      {tab === 'settings' && (
        <form
          onSubmit={(e) => void handleSaveSettingsSubmit(e)}
          className="mt-6 sm:mt-8 max-w-2xl border border-line bg-surface p-4 sm:p-6 space-y-4"
        >
          <h2 className="font-editorial text-xl sm:text-2xl font-semibold text-ink">
            Paramètres configurables
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">Nom du bénéficiaire</label>
              <input
                type="text"
                value={beneficiaryName}
                onChange={(e) => setBeneficiaryName(e.target.value)}
                className="w-full rounded-sm border border-line bg-paper px-3 py-2.5 text-base sm:text-sm text-ink min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Numéro bénéficiaire (10 chiffres)
              </label>
              <input
                type="text"
                maxLength={10}
                value={beneficiaryPhone}
                onChange={(e) => setBeneficiaryPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                className="w-full rounded-sm border border-line bg-paper px-3 py-2.5 text-base sm:text-sm text-ink tabular-nums min-h-[44px]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Taux de conversion indicatif (1 USD en CDF)
            </label>
            <input
              type="number"
              value={usdToCdfRate}
              onChange={(e) => setUsdToCdfRate(e.target.value)}
              className="w-full rounded-sm border border-line bg-paper px-3 py-2.5 text-base sm:text-sm text-ink tabular-nums min-h-[44px]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Préfixes opérateurs pris en charge (séparés par des virgules)
            </label>
            <input
              type="text"
              value={prefixesText}
              onChange={(e) => setPrefixesText(e.target.value)}
              className="w-full rounded-sm border border-line bg-paper px-3 py-2.5 text-base sm:text-sm text-ink tabular-nums min-h-[44px]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Expéditeurs SMS Mobile Money surveillés (ex. 436)
            </label>
            <input
              type="text"
              value={sendersText}
              onChange={(e) => setSendersText(e.target.value)}
              className="w-full rounded-sm border border-line bg-paper px-3 py-2.5 text-base sm:text-sm text-ink tabular-nums min-h-[44px]"
            />
          </div>

          <button
            type="submit"
            className="w-full sm:w-auto cursor-pointer rounded-sm bg-cobalt px-5 py-2.5 text-sm font-medium text-white hover:bg-cobalt-hover min-h-[44px]"
          >
            Enregistrer la configuration
          </button>
        </form>
      )}
    </section>
  );
}
