import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  KeyRound,
  Wallet,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import { Book, OrderRecord, SurplusChoice, UserProfile } from '../types';
import { formatMoney, formatRemainingTime, sha256Hex } from '../utils/crypto';

interface OrdersPanelProps {
  orders: OrderRecord[];
  books: Book[];
  profile: UserProfile | null;
  onValidateCode: (order: OrderRecord, submittedCodeHash: string) => Promise<void>;
  onChooseSurplus: (order: OrderRecord, choice: Exclude<SurplusChoice, 'none'>) => Promise<void>;
  onExpireOrder: (orderId: string) => Promise<void>;
  onOpenPaymentAuth: (order: OrderRecord) => void;
  onNotify: (msg: string) => void;
}

type OrderFilter = 'all' | 'pending' | 'confirmed' | 'expired';

const STATUS_LABELS: Record<OrderRecord['status'], string> = {
  pending_payment: 'En attente de paiement',
  needs_review: 'Vérification manuelle',
  confirmed: 'Paiement confirmé',
  expired: 'Expirée',
};

const SHORT_STATUS_LABELS: Record<OrderRecord['status'], string> = {
  pending_payment: 'En attente',
  needs_review: 'Vérification',
  confirmed: 'Confirmée',
  expired: 'Expirée',
};

export function OrdersPanel({
  orders,
  books: _books,
  profile,
  onValidateCode,
  onChooseSurplus,
  onExpireOrder,
  onOpenPaymentAuth,
  onNotify,
}: OrdersPanelProps) {
  const [codeInputs, setCodeInputs] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<OrderFilter>('all');
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      const visuallyExpired =
        order.status === 'pending_payment' && order.expiresAtMs - nowMs <= 0;
      if (filter === 'all') return true;
      if (filter === 'confirmed') return order.status === 'confirmed';
      if (filter === 'expired') return order.status === 'expired' || visuallyExpired;
      return (
        (order.status === 'pending_payment' && !visuallyExpired) ||
        order.status === 'needs_review'
      );
    });
  }, [orders, filter, nowMs]);

  const handleSubmitCode = async (order: OrderRecord) => {
    const code = (codeInputs[order.id] || '').replace(/\D/g, '');
    if (code.length !== 6) {
      setErrors((prev) => ({
        ...prev,
        [order.id]: 'Veuillez saisir le code exact à 6 chiffres reçu par SMS.',
      }));
      return;
    }
    setBusyId(order.id);
    setErrors((prev) => ({ ...prev, [order.id]: '' }));
    try {
      const hash = await sha256Hex(code);
      if (order.validationCodeHash && hash !== order.validationCodeHash) {
        setErrors((prev) => ({
          ...prev,
          [order.id]: 'Code incorrect pour cette commande.',
        }));
        return;
      }
      await onValidateCode(order, hash);
      onNotify('Code validé. Vos PDF sont prêts à télécharger.');
    } catch {
      setErrors((prev) => ({
        ...prev,
        [order.id]: 'Code invalide ou déjà utilisé pour cette commande.',
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadPdf = async (order: OrderRecord, bookId: string) => {
    const snapshot = order.items.find((i) => i.bookId === bookId);
    if (!snapshot) return;
    setBusyId(`${order.id}-${bookId}`);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Session expirée.');
      const res = await fetch('/api/downloads/ticket', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: order.id,
          bookId: snapshot.bookId,
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error || 'Téléchargement refusé.');
      }
      const { downloadUrl } = (await res.json()) as { downloadUrl: string };
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      onNotify(`Téléchargement sécurisé lancé : ${snapshot.title}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erreur lors du téléchargement.');
    } finally {
      setBusyId(null);
    }
  };

  const filterTabs: Array<{ id: OrderFilter; label: string; shortLabel: string }> = [
    { id: 'all', label: 'Toutes', shortLabel: 'Toutes' },
    { id: 'pending', label: 'En attente', shortLabel: 'Attente' },
    { id: 'confirmed', label: 'Confirmées', shortLabel: 'Validées' },
    { id: 'expired', label: 'Expirées', shortLabel: 'Expirées' },
  ];

  return (
    <section className="mx-auto flex h-[calc(100dvh-6.25rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] md:h-auto max-w-[1100px] flex-col px-2.5 sm:px-6 lg:px-8 pt-2 pb-2 md:py-10">
      {/* Compact pinned header + credits */}
      <div className="shrink-0 space-y-2 pb-2.5 sm:pb-5 border-b border-line">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-editorial text-xl sm:text-3xl font-bold text-navy leading-tight">
              Mes commandes
            </h1>
            <p className="hidden sm:block mt-1 text-sm text-ink-muted">
              Suivez l’état de vos paiements Mobile Money, rouvrez l’autorisation et téléchargez vos
              PDF nominatifs dès confirmation.
            </p>
          </div>

          {/* Credits summary cards — CDF first */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 tabular-nums shrink-0">
            <div className="rounded-lg border border-success-border bg-success-soft px-2 sm:px-3 py-1 sm:py-2">
              <p className="flex items-center gap-1 text-[9px] sm:text-[11px] font-semibold text-success leading-none">
                <Wallet className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>CDF</span>
              </p>
              <p className="mt-0.5 text-[11px] sm:text-sm font-extrabold text-navy leading-none">
                {formatMoney(profile?.creditCdf || 0, 'CDF')}
              </p>
            </div>
            <div className="rounded-lg border border-cobalt-border bg-cobalt-soft px-2 sm:px-3 py-1 sm:py-2">
              <p className="flex items-center gap-1 text-[9px] sm:text-[11px] font-semibold text-cobalt leading-none">
                <Wallet className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>USD</span>
              </p>
              <p className="mt-0.5 text-[11px] sm:text-sm font-extrabold text-navy leading-none">
                {formatMoney(profile?.creditUsd || 0, 'USD')}
              </p>
            </div>
          </div>
        </div>

        {/* Filter tabs — 4 equal columns on mobile, zero horizontal scroll */}
        <div className="grid grid-cols-4 sm:flex sm:flex-wrap gap-1.5 sm:gap-2">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`cursor-pointer rounded-lg px-2 sm:px-4 py-1.5 sm:py-2 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[34px] sm:min-h-[38px] text-center truncate ${
                filter === tab.id
                  ? 'bg-navy text-white shadow-xs'
                  : 'border border-line bg-surface text-ink-muted hover:text-navy'
              }`}
            >
              <span className="sm:hidden">{tab.shortLabel}</span>
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Bounded list area */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-2.5 sm:pt-5">
        {filteredOrders.length === 0 ? (
          <div className="rounded-2xl border border-line bg-surface px-4 py-8 sm:py-14 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
            <p className="font-editorial text-lg sm:text-2xl font-bold text-navy">
              {orders.length === 0
                ? 'Aucune commande pour le moment'
                : 'Aucune commande dans cet onglet'}
            </p>
            <p className="mt-1.5 text-xs sm:text-sm text-ink-muted">
              {orders.length === 0
                ? 'Vos achats numériques apparaîtront ici dès la validation de votre panier.'
                : 'Changez de filtre pour consulter vos autres commandes.'}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 sm:space-y-4 pb-2">
            {filteredOrders.map((order) => {
              const remainingMs = order.expiresAtMs - nowMs;
              const visuallyExpired =
                order.status === 'pending_payment' && remainingMs <= 0;

              const statusKey = visuallyExpired ? 'expired' : order.status;
              const badgeClass =
                statusKey === 'confirmed'
                  ? 'bg-success-soft text-success border-success-border'
                  : statusKey === 'pending_payment'
                    ? 'bg-pending-soft text-pending border-[#f2c97d]'
                    : statusKey === 'needs_review'
                      ? 'bg-cobalt-soft text-cobalt border-cobalt-border'
                      : 'bg-mat text-ink-muted border-line';

              return (
                <article
                  key={order.id}
                  className="rounded-2xl border border-line bg-surface p-3 sm:p-5 space-y-2.5 sm:space-y-3.5 shadow-[0_2px_10px_rgba(11,30,120,0.05)]"
                >
                  {/* Top summary row */}
                  <div className="flex items-start justify-between gap-2 border-b border-line pb-2 sm:pb-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] sm:text-xs text-ink-subtle tabular-nums">
                        <span className="font-bold text-navy break-all">{order.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{order.payerPhone}</span>
                        {order.payerName && (
                          <span className="hidden sm:inline font-medium text-ink">
                            · {order.payerName}
                          </span>
                        )}
                      </div>

                      <div className="mt-1">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] sm:text-xs font-semibold ${badgeClass}`}
                        >
                          {statusKey === 'confirmed' && (
                            <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                          )}
                          {statusKey === 'pending_payment' && (
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                          )}
                          {(statusKey === 'needs_review' || statusKey === 'expired') && (
                            <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                          )}
                          <span className="sm:hidden">{SHORT_STATUS_LABELS[statusKey]}</span>
                          <span className="hidden sm:inline">{STATUS_LABELS[statusKey]}</span>
                        </span>
                      </div>
                    </div>

                    <div className="text-right tabular-nums shrink-0">
                      <p className="text-base sm:text-xl font-extrabold text-navy leading-tight">
                        {formatMoney(order.amountDue, order.currency)}
                      </p>
                      <p className="text-[10px] sm:text-xs font-medium text-ink-subtle">
                        {order.currency}
                      </p>
                    </div>
                  </div>

                  {/* Locked items list + direct PDF download when confirmed */}
                  <ul className="space-y-1.5">
                    {order.items.map((item) => (
                      <li
                        key={`${order.id}-${item.bookId}`}
                        className="flex items-center justify-between gap-2 rounded-xl bg-paper px-2.5 sm:px-3.5 py-2 text-xs sm:text-sm"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-navy truncate block">{item.title}</span>
                          <span className="text-ink-muted text-[10px] sm:text-xs truncate block">
                            {item.author} (PDF)
                          </span>
                        </div>

                        {order.status === 'confirmed' &&
                        (!order.validationCodeHash || order.codeValidated) ? (
                          <button
                            type="button"
                            disabled={busyId === `${order.id}-${item.bookId}`}
                            onClick={() => handleDownloadPdf(order, item.bookId)}
                            className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg bg-indigo-cta px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap shadow-xs min-h-[34px] shrink-0"
                          >
                            <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {busyId === `${order.id}-${item.bookId}`
                                ? '…'
                                : 'Télécharger PDF'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-[11px] sm:text-xs font-semibold text-ink-muted tabular-nums shrink-0">
                            {formatMoney(item.unitPrice, order.currency)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>

                  {/* Pending countdown + reopen authorization screen */}
                  {order.status === 'pending_payment' && !visuallyExpired && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-cobalt-border bg-cobalt-soft/60 px-2.5 sm:px-4 py-2 text-[11px] sm:text-xs text-ink-muted">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Clock className="h-3.5 w-3.5 text-cobalt shrink-0" aria-hidden="true" />
                        <span className="truncate tabular-nums">
                          {order.beneficiaryPhone} ·{' '}
                          <strong className="text-navy">
                            {formatRemainingTime(remainingMs)}
                          </strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenPaymentAuth(order)}
                        className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg bg-indigo-cta px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap min-h-[34px]"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Autorisation</span>
                      </button>
                    </div>
                  )}

                  {order.status === 'needs_review' && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-cobalt-border bg-cobalt-soft/60 px-3 py-2 text-[11px] sm:text-xs text-cobalt">
                      <span className="leading-snug">
                        Paiement reçu — vérification manuelle en cours.
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenPaymentAuth(order)}
                        className="shrink-0 cursor-pointer rounded-lg border border-cobalt-border bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-navy hover:bg-paper min-h-[32px]"
                      >
                        Détails
                      </button>
                    </div>
                  )}

                  {(visuallyExpired || order.status === 'expired') && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-[11px] sm:text-xs text-[#991b1b]">
                      <span className="leading-snug truncate">Délai expiré (20 min).</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {visuallyExpired && order.status === 'pending_payment' && (
                          <button
                            type="button"
                            onClick={() => onExpireOrder(order.id)}
                            className="cursor-pointer font-semibold underline"
                          >
                            Actualiser
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenPaymentAuth(order)}
                          className="cursor-pointer font-semibold text-navy underline"
                        >
                          Détails
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Legacy 6-digit validation code input ONLY for older orders created with a code hash */}
                  {order.status === 'confirmed' &&
                    Boolean(order.validationCodeHash) &&
                    !order.codeValidated && (
                      <div className="rounded-xl border border-success-border bg-success-soft/70 p-3 space-y-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-navy">
                          <KeyRound className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                          <span>Ancien code de validation à 6 chiffres</span>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={codeInputs[order.id] || ''}
                            onChange={(e) =>
                              setCodeInputs((prev) => ({
                                ...prev,
                                [order.id]: e.target.value.replace(/\D/g, '').slice(0, 6),
                              }))
                            }
                            placeholder="000000"
                            className="flex-1 rounded-lg border border-success-border bg-surface px-3 py-1.5 text-center text-base font-bold tracking-[0.25em] text-navy focus:border-cobalt focus:outline-none tabular-nums min-h-[38px]"
                          />
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => handleSubmitCode(order)}
                            className="cursor-pointer rounded-lg bg-indigo-cta px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-cta-hover whitespace-nowrap min-h-[38px]"
                          >
                            {busyId === order.id ? '…' : 'Valider'}
                          </button>
                        </div>
                        {errors[order.id] && (
                          <p className="text-[11px] font-semibold text-[#b91c1c]">
                            {errors[order.id]}
                          </p>
                        )}
                      </div>
                    )}

                  {/* Surplus choice */}
                  {order.status === 'confirmed' && order.surplusAmount > 0 && (
                    <div className="rounded-xl border border-cobalt-border bg-cobalt-soft/50 p-2.5 sm:p-3 space-y-2 text-[11px] sm:text-xs">
                      <div className="flex flex-wrap justify-between gap-1.5">
                        <span className="font-bold text-navy">
                          Surplus : {formatMoney(order.surplusAmount, order.currency)}
                        </span>
                        {order.surplusChoice !== 'none' && (
                          <span className="text-cobalt font-semibold">
                            {order.surplusChoice === 'credit'
                              ? 'Crédit client'
                              : `Remboursement (${order.refundStatus === 'completed' ? 'effectué' : 'en attente'})`}
                          </span>
                        )}
                      </div>

                      {order.surplusChoice === 'none' ? (
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'credit')}
                            className="cursor-pointer rounded-lg bg-cobalt px-2.5 py-1.5 font-semibold text-white hover:bg-cobalt-hover min-h-[34px]"
                          >
                            Crédit client
                          </button>
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'refund')}
                            className="cursor-pointer rounded-lg border border-line bg-surface px-2.5 py-1.5 font-semibold text-navy hover:border-cobalt min-h-[34px]"
                          >
                            Remboursement
                          </button>
                        </div>
                      ) : (
                        order.surplusChoice === 'refund' && (
                          <p className="text-ink-muted tabular-nums">
                            Frais : {formatMoney(order.transferFee, order.currency)} · Net :{' '}
                            <strong className="text-navy">
                              {formatMoney(order.netRefundAmount, order.currency)}
                            </strong>
                          </p>
                        )
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
