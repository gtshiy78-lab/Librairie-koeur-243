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

  const filterTabs: Array<{ id: OrderFilter; label: string }> = [
    { id: 'all', label: 'Toutes' },
    { id: 'pending', label: 'En attente' },
    { id: 'confirmed', label: 'Confirmées' },
    { id: 'expired', label: 'Expirées' },
  ];

  return (
    <section className="mx-auto max-w-[1100px] px-3.5 sm:px-6 lg:px-8 py-7 sm:py-10 lg:py-12">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-5 pb-5 sm:pb-6 border-b border-line">
        <div className="min-w-0">
          <h1 className="font-editorial text-2xl sm:text-3xl lg:text-4xl font-bold text-navy leading-tight">
            Mes commandes
          </h1>
          <p className="mt-1.5 text-xs sm:text-sm text-ink-muted leading-relaxed">
            Suivez l’état de vos paiements Mobile Money, rouvrez l’autorisation de paiement et
            téléchargez vos PDF nominatifs dès confirmation.
          </p>
        </div>

        {/* Credits summary cards — CDF first */}
        <div className="grid grid-cols-2 sm:flex gap-2.5 sm:gap-3 tabular-nums w-full md:w-auto shrink-0">
          <div className="rounded-xl border border-success-border bg-success-soft px-3 sm:px-4 py-2.5 min-w-0 sm:min-w-[132px]">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-success">
              <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Crédit CDF</span>
            </p>
            <p className="mt-0.5 text-sm sm:text-base font-extrabold text-navy break-words">
              {formatMoney(profile?.creditCdf || 0, 'CDF')}
            </p>
          </div>
          <div className="rounded-xl border border-cobalt-border bg-cobalt-soft px-3 sm:px-4 py-2.5 min-w-0 sm:min-w-[120px]">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-cobalt">
              <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Crédit USD</span>
            </p>
            <p className="mt-0.5 text-sm sm:text-base font-extrabold text-navy break-words">
              {formatMoney(profile?.creditUsd || 0, 'USD')}
            </p>
          </div>
        </div>
      </div>

      {/* Filter tabs matching Screen 10 */}
      <div className="mt-5 sm:mt-6 flex items-center gap-2 overflow-x-auto pb-1 -mx-3.5 px-3.5 sm:mx-0 sm:px-0 sm:flex-wrap">
        {filterTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
              filter === tab.id
                ? 'bg-navy text-white shadow-xs'
                : 'border border-line bg-surface text-ink-muted hover:text-navy'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {filteredOrders.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-line bg-surface px-6 py-16 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
          <p className="font-editorial text-2xl font-bold text-navy">
            {orders.length === 0
              ? 'Aucune commande pour le moment'
              : 'Aucune commande dans cet onglet'}
          </p>
          <p className="mt-2 text-sm text-ink-muted">
            {orders.length === 0
              ? 'Vos achats numériques apparaîtront ici dès la validation de votre panier.'
              : 'Changez de filtre pour consulter vos autres commandes.'}
          </p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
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
                className="rounded-2xl border border-line bg-surface p-4 sm:p-6 space-y-4 shadow-[0_2px_10px_rgba(11,30,120,0.05)]"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-line pb-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-subtle tabular-nums">
                      <span className="font-bold text-navy break-all">{order.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-ink-muted">{order.currency}</span>
                      <span aria-hidden="true">·</span>
                      <span>{order.payerPhone}</span>
                      {order.payerName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-ink break-words">{order.payerName}</span>
                        </>
                      )}
                    </div>

                    <div className="mt-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${badgeClass}`}
                      >
                        {statusKey === 'confirmed' && (
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {statusKey === 'pending_payment' && (
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {(statusKey === 'needs_review' || statusKey === 'expired') && (
                          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{STATUS_LABELS[statusKey]}</span>
                      </span>
                    </div>
                  </div>

                  <div className="text-left sm:text-right tabular-nums">
                    <p className="text-xl font-extrabold text-navy">
                      {formatMoney(order.amountDue, order.currency)}
                    </p>
                    {order.creditApplied > 0 && (
                      <p className="text-xs text-success font-medium">
                        Crédit appliqué : {formatMoney(order.creditApplied, order.currency)}
                      </p>
                    )}
                  </div>
                </div>

                {/* Locked items list */}
                <ul className="space-y-2.5">
                  {order.items.map((item) => (
                    <li
                      key={`${order.id}-${item.bookId}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl bg-paper px-3.5 py-2.5 text-sm"
                    >
                      <div className="min-w-0 break-words">
                        <span className="font-bold text-navy">{item.title}</span>
                        <span className="text-ink-muted text-xs">
                          {' '}
                          · {item.author} (PDF)
                        </span>
                      </div>

                      {order.status === 'confirmed' && (!order.validationCodeHash || order.codeValidated) ? (
                        <button
                          type="button"
                          disabled={busyId === `${order.id}-${item.bookId}`}
                          onClick={() => handleDownloadPdf(order, item.bookId)}
                          className="inline-flex w-full sm:w-auto cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-cta px-4 py-2.5 sm:py-2 text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap shadow-xs min-h-[42px] sm:min-h-[38px]"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {busyId === `${order.id}-${item.bookId}`
                              ? 'Préparation…'
                              : 'Télécharger PDF'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-xs font-semibold text-ink-muted tabular-nums shrink-0">
                          {formatMoney(item.unitPrice, order.currency)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>

                {/* Pending countdown + reopen authorization screen */}
                {order.status === 'pending_payment' && !visuallyExpired && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-cobalt-border bg-cobalt-soft/60 px-4 py-3 text-xs text-ink-muted">
                    <div className="flex items-start sm:items-center gap-2 min-w-0">
                      <Clock className="h-4 w-4 text-cobalt shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                      <span>
                        Votre paiement est attendu. Envoyez{' '}
                        <strong className="text-navy tabular-nums">
                          {formatMoney(order.amountDue, order.currency)}
                        </strong>{' '}
                        au{' '}
                        <strong className="text-navy tabular-nums">{order.beneficiaryPhone}</strong>{' '}
                        ({order.beneficiaryName}) · Reste{' '}
                        <strong className="text-navy tabular-nums">
                          {formatRemainingTime(remainingMs)}
                        </strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenPaymentAuth(order)}
                      className="inline-flex w-full sm:w-auto shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-cta px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap min-h-[38px]"
                    >
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Voir l’autorisation</span>
                    </button>
                  </div>
                )}

                {order.status === 'needs_review' && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-cobalt-border bg-cobalt-soft/60 px-4 py-3 text-xs text-cobalt">
                    <span>
                      Votre paiement a été reçu, mais nécessite une vérification supplémentaire.
                      Nous vous informerons dès que votre commande sera traitée.
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenPaymentAuth(order)}
                      className="inline-flex w-full sm:w-auto shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cobalt-border bg-surface px-3.5 py-2 text-xs font-semibold text-navy hover:bg-paper min-h-[38px]"
                    >
                      <span>Détails</span>
                    </button>
                  </div>
                )}

                {(visuallyExpired || order.status === 'expired') && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-xs text-[#991b1b]">
                    <span>
                      Le délai de paiement est expiré. Si vous avez effectué un transfert,
                      contactez notre assistance pour une vérification.
                    </span>
                    <div className="flex items-center gap-3 shrink-0">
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
                {order.status === 'confirmed' && Boolean(order.validationCodeHash) && !order.codeValidated && (
                  <div className="rounded-xl border border-success-border bg-success-soft/70 p-4 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-bold text-navy">
                      <KeyRound className="h-4 w-4 text-success shrink-0" aria-hidden="true" />
                      <span>
                        Saisissez votre ancien code de validation à 6 chiffres pour débloquer vos
                        PDF
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2.5 max-w-md">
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
                        className="flex-1 rounded-xl border border-success-border bg-surface px-4 py-2.5 text-center text-base sm:text-lg font-bold tracking-[0.28em] text-navy focus:border-cobalt focus:outline-none tabular-nums min-h-[46px]"
                      />
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => handleSubmitCode(order)}
                        className="cursor-pointer rounded-xl bg-indigo-cta px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap shadow-xs min-h-[46px]"
                      >
                        {busyId === order.id ? 'Vérification…' : 'Valider le code'}
                      </button>
                    </div>
                    {errors[order.id] && (
                      <p className="text-xs font-semibold text-[#b91c1c]">{errors[order.id]}</p>
                    )}
                  </div>
                )}

                {order.status === 'confirmed' && (!order.validationCodeHash || order.codeValidated) && (
                  <div className="flex items-center gap-2 text-xs font-medium text-success pt-1">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      Paiement confirmé ! Votre commande est validée — chaque PDF téléchargé est
                      nominatif et protégé.
                    </span>
                  </div>
                )}

                {/* Surplus choice */}
                {order.status === 'confirmed' && order.surplusAmount > 0 && (
                  <div className="rounded-xl border border-cobalt-border bg-cobalt-soft/50 p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-bold text-navy">
                        Surplus détecté : {formatMoney(order.surplusAmount, order.currency)}
                      </span>
                      {order.surplusChoice !== 'none' && (
                        <span className="text-cobalt font-semibold">
                          {order.surplusChoice === 'credit'
                            ? 'Converti en crédit client'
                            : `Remboursement demandé (${order.refundStatus === 'completed' ? 'effectué' : 'en attente'})`}
                        </span>
                      )}
                    </div>

                    {order.surplusChoice === 'none' ? (
                      <>
                        <p className="text-ink-muted leading-relaxed">
                          Choisissez comment utiliser ce surplus. En cas de remboursement, le montant
                          reçu peut être inférieur au surplus initial en raison des frais de
                          transfert Mobile Money.
                        </p>
                        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'credit')}
                            className="w-full sm:w-auto cursor-pointer rounded-lg bg-cobalt px-3.5 py-2.5 font-semibold text-white hover:bg-cobalt-hover min-h-[42px]"
                          >
                            Option A : Garder en crédit client
                          </button>
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'refund')}
                            className="w-full sm:w-auto cursor-pointer rounded-lg border border-line bg-surface px-3.5 py-2.5 font-semibold text-navy hover:border-cobalt min-h-[42px]"
                          >
                            Option B : Demander un remboursement
                          </button>
                        </div>
                      </>
                    ) : (
                      order.surplusChoice === 'refund' && (
                        <p className="text-ink-muted tabular-nums">
                          Frais de transfert : {formatMoney(order.transferFee, order.currency)} ·
                          Net à rembourser :{' '}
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
    </section>
  );
}
