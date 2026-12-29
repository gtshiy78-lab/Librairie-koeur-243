import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import { OrderRecord, PublicAppConfig } from '../types';
import { formatMoney, formatRemainingTime } from '../utils/crypto';
import { FlagCdfIcon, FlagUsdIcon } from './BrandMark';

interface PaymentAuthorizationScreenProps {
  order: OrderRecord;
  config: PublicAppConfig;
  onGoToOrders: () => void;
  onGoToStore: () => void;
  onExpireOrder: (orderId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

function detectIndicativeOperator(phone: string): string {
  const prefix = phone.replace(/\D+/g, '').slice(0, 3);
  if (['097', '098', '099', '096'].includes(prefix)) return 'Airtel Money';
  if (['081', '082', '083'].includes(prefix)) return 'M-Pesa (Vodacom)';
  if (['080', '084', '085', '089'].includes(prefix)) return 'Orange Money';
  return 'Airtel Money';
}

function formatTimeClock(ms: number): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lubumbashi',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export function PaymentAuthorizationScreen({
  order,
  config,
  onGoToOrders,
  onGoToStore,
  onExpireOrder,
  onNotify,
}: PaymentAuthorizationScreenProps) {
  const [nowMs, setNowMs] = useState(Date.now());
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [busyBookId, setBusyBookId] = useState<string | null>(null);
  const [selectedOperator, setSelectedOperator] = useState<string>(() => {
    const detected = detectIndicativeOperator(order.payerPhone);
    const exists = config.ussdGuides.some((g) => g.operator === detected);
    return exists ? detected : config.ussdGuides[0]?.operator || 'Airtel Money';
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (order.status === 'pending_payment' && current >= order.expiresAtMs) {
        void onExpireOrder(order.id);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [order.id, order.status, order.expiresAtMs, onExpireOrder]);

  const remainingMs = Math.max(0, order.expiresAtMs - nowMs);
  const effectiveStatus: OrderRecord['status'] =
    order.status === 'pending_payment' && remainingMs <= 0
      ? 'expired'
      : order.status;

  const isUnlocked =
    effectiveStatus === 'confirmed' &&
    (!order.validationCodeHash || Boolean(order.codeValidated));

  const activeGuide = useMemo(() => {
    return (
      config.ussdGuides.find((g) => g.operator === selectedOperator) ||
      config.ussdGuides[0] ||
      null
    );
  }, [config.ussdGuides, selectedOperator]);

  const currencyLabel = order.currency === 'CDF' ? 'CDF' : 'USD';
  const formattedAmount = formatMoney(order.amountDue, order.currency);
  const expiresAtClock = formatTimeClock(order.expiresAtMs);

  const handleCopyBeneficiary = async () => {
    const text = order.beneficiaryPhone;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const el = document.createElement('textarea');
        el.value = text;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.left = '-9999px';
        document.body.appendChild(el);
        el.select();
        copied = document.execCommand('copy');
        el.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedPhone(true);
      onNotify(`Numéro bénéficiaire ${text} copié.`);
      window.setTimeout(() => setCopiedPhone(false), 2200);
    } else {
      onNotify(`Copiez manuellement le numéro : ${text}`);
    }
  };

  const handleDownloadPdf = async (bookId: string, title: string) => {
    setBusyBookId(bookId);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Session expirée. Reconnectez-vous.');
      const res = await fetch('/api/downloads/ticket', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orderId: order.id, bookId }),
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
      onNotify(`Téléchargement sécurisé lancé : ${title}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erreur lors du téléchargement.');
    } finally {
      setBusyBookId(null);
    }
  };

  const statusConfig = {
    pending_payment: {
      label: 'En attente de paiement',
      message:
        'Votre paiement est attendu. Vous pouvez effectuer le transfert vers le numéro indiqué.',
      boxClass: 'border-[#f2c97d] bg-pending-soft/90 text-[#78350f]',
      icon: Clock,
    },
    confirmed: {
      label: 'Paiement confirmé',
      message: 'Paiement confirmé ! Votre commande est validée.',
      boxClass: 'border-success-border bg-success-soft text-success',
      icon: CheckCircle2,
    },
    expired: {
      label: 'Délai expiré',
      message:
        'Le délai de paiement est expiré. Si vous avez effectué un transfert, contactez notre assistance pour une vérification.',
      boxClass: 'border-[#fecaca] bg-[#fef2f2] text-[#991b1b]',
      icon: AlertCircle,
    },
    needs_review: {
      label: 'Vérification manuelle',
      message:
        'Votre paiement a été reçu, mais nécessite une vérification supplémentaire. Nous vous informerons dès que votre commande sera traitée.',
      boxClass: 'border-cobalt-border bg-cobalt-soft text-cobalt',
      icon: AlertCircle,
    },
  }[effectiveStatus];

  const StatusIcon = statusConfig.icon;

  return (
    <section className="mx-auto max-w-[760px] px-3.5 sm:px-6 lg:px-8 py-6 sm:py-9 lg:py-11 space-y-5">
      {/* Top navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onGoToOrders}
          className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-navy hover:border-cobalt hover:bg-cobalt-soft/50 transition-colors min-h-[40px]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" strokeWidth={1.9} aria-hidden="true" />
          <span>Mes commandes</span>
        </button>

        <span className="text-xs font-semibold text-ink-subtle tabular-nums break-all">
          Commande <strong className="text-navy">{order.id}</strong>
        </span>
      </div>

      {/* Main header card */}
      <div className="rounded-2xl border border-line bg-surface p-5 sm:p-6 shadow-[0_4px_18px_rgba(11,30,120,0.06)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-line pb-4">
          <div className="min-w-0 space-y-1.5">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-navy leading-tight">
              Autorisation de paiement
            </h1>
            <p className="text-xs sm:text-sm text-ink-muted leading-relaxed">
              Synchronisation automatique active — aucun SMS ne vous est envoyé pour payer.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 shrink-0">
            {order.currency === 'CDF' ? (
              <FlagCdfIcon className="h-5 w-7 rounded-[2px] shrink-0" />
            ) : (
              <FlagUsdIcon className="h-5 w-7 rounded-[2px] shrink-0" />
            )}
            <span className="text-xs font-bold text-navy">{currencyLabel}</span>
          </div>
        </div>

        {/* Real-time status banner */}
        <div
          role="status"
          aria-live="polite"
          className={`flex items-start gap-3 rounded-xl border px-4 py-3.5 text-xs sm:text-sm leading-relaxed ${statusConfig.boxClass}`}
        >
          <StatusIcon className="h-5 w-5 shrink-0 mt-0.5" strokeWidth={2} aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-bold">{statusConfig.label}</p>
            <p className="mt-0.5">{statusConfig.message}</p>
          </div>
        </div>

        {/* 20-minute countdown (only while pending) */}
        {effectiveStatus === 'pending_payment' && (
          <div className="rounded-2xl border border-cobalt-border bg-cobalt-soft/55 px-4 py-5 text-center space-y-1.5">
            <div className="inline-flex items-center justify-center gap-2.5 text-navy">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-surface text-indigo-cta shadow-xs">
                <Clock className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="font-editorial text-4xl sm:text-[42px] font-extrabold tracking-tight text-navy tabular-nums">
                {formatRemainingTime(remainingMs)}
              </span>
            </div>
            <p className="text-xs font-medium text-ink-muted tabular-nums">
              Délai de validité : {config.paymentWindowMinutes} minutes
              {expiresAtClock ? ` (expiration à ${expiresAtClock}, heure de Lubumbashi)` : ''}
            </p>
          </div>
        )}

        {/* Explicit payment authorization message */}
        {effectiveStatus === 'pending_payment' && (
          <div className="rounded-xl border border-success-border bg-success-soft/70 p-4 text-xs sm:text-sm text-navy leading-relaxed flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 shrink-0 text-success mt-0.5" aria-hidden="true" />
            <p>
              Votre demande de paiement est enregistrée. Vous pouvez maintenant envoyer exactement{' '}
              <strong className="tabular-nums">{formattedAmount}</strong> ({currencyLabel}) au
              numéro <strong className="tabular-nums">{order.beneficiaryPhone}</strong>, au nom de{' '}
              <strong>{order.beneficiaryName}</strong>. Effectuez le paiement dans les{' '}
              {config.paymentWindowMinutes} minutes. Votre commande sera confirmée après
              vérification de la transaction.
            </p>
          </div>
        )}

        {/* Amount & beneficiary details */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
          <div className="rounded-xl border border-line bg-paper p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">
              Montant exact à payer
            </p>
            <p className="font-editorial text-2xl sm:text-3xl font-extrabold text-cobalt tabular-nums break-words">
              {formattedAmount}
            </p>
            <p className="text-xs font-medium text-ink-muted">Devise : {currencyLabel}</p>
          </div>

          <div className="rounded-xl border border-line bg-paper p-4 space-y-2">
            <div className="space-y-0.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">
                Bénéficiaire Mobile Money
              </p>
              <p className="text-base font-bold text-navy break-words">
                {order.beneficiaryName}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="font-editorial text-xl font-extrabold text-navy tabular-nums">
                {order.beneficiaryPhone}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyBeneficiary()}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all duration-150 active:scale-[0.96] min-h-[38px] ${
                  copiedPhone
                    ? 'bg-success text-white'
                    : 'bg-indigo-cta text-white hover:bg-indigo-cta-hover'
                }`}
              >
                {copiedPhone ? (
                  <>
                    <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                    <span>Copié</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                    <span>Copier le numéro</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Declared payer summary */}
        <div className="rounded-xl border border-line bg-surface p-4 space-y-2 text-xs sm:text-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="text-ink-muted inline-flex items-center gap-1.5">
              <Smartphone className="h-4 w-4 text-ink-subtle shrink-0" aria-hidden="true" />
              <span>Numéro Mobile Money déclaré</span>
            </span>
            <strong className="text-navy tabular-nums">{order.payerPhone}</strong>
          </div>
          {order.currency === 'USD' && order.payerName && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-2">
              <span className="text-ink-muted">Titulaire déclaré (USD)</span>
              <strong className="text-navy break-words">{order.payerName}</strong>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-2">
            <span className="text-ink-muted">Statut de la commande</span>
            <strong className="text-navy">{statusConfig.label}</strong>
          </div>
        </div>

        {/* Ordered books + direct PDF download when confirmed */}
        <div className="space-y-2.5 pt-1">
          <h2 className="text-xs font-bold uppercase tracking-wide text-ink-subtle">
            Livre(s) inclus dans cette commande
          </h2>
          <ul className="space-y-2">
            {order.items.map((item) => (
              <li
                key={`${order.id}-${item.bookId}`}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl bg-paper px-3.5 py-3 text-sm"
              >
                <div className="min-w-0 break-words">
                  <span className="font-bold text-navy">{item.title}</span>
                  <span className="text-xs text-ink-muted"> · {item.author} (PDF)</span>
                </div>
                {isUnlocked ? (
                  <button
                    type="button"
                    disabled={busyBookId === item.bookId}
                    onClick={() => void handleDownloadPdf(item.bookId, item.title)}
                    className="inline-flex w-full sm:w-auto cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-cta px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap min-h-[40px]"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {busyBookId === item.bookId ? 'Préparation…' : 'Télécharger PDF'}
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
        </div>
      </div>

      {/* Operator-adapted payment instructions (shown while waiting for payment) */}
      {effectiveStatus === 'pending_payment' && activeGuide && (
        <div className="rounded-2xl border border-line bg-surface p-5 sm:p-6 shadow-[0_2px_10px_rgba(11,30,120,0.05)] space-y-4">
          <div className="space-y-1">
            <h2 className="font-editorial text-xl sm:text-2xl font-bold text-navy">
              Instructions par opérateur
            </h2>
            <p className="text-xs text-ink-muted leading-relaxed">
              Sélectionnez votre opérateur réel (en raison de la portabilité des numéros, le préfixe
              est indicatif).
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {config.ussdGuides.map((guide) => {
              const active = guide.operator === activeGuide.operator;
              return (
                <button
                  key={guide.operator}
                  type="button"
                  onClick={() => setSelectedOperator(guide.operator)}
                  className={`cursor-pointer rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors min-h-[40px] ${
                    active
                      ? 'bg-navy text-white shadow-xs'
                      : 'border border-line bg-paper text-ink-muted hover:text-navy hover:border-line-strong'
                  }`}
                >
                  {guide.operator}
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-cobalt-border bg-cobalt-soft/65 p-4 space-y-2">
            <p className="text-xs font-bold text-navy">{activeGuide.operator}</p>
            <ol className="space-y-1.5 text-xs sm:text-[13px] text-ink list-decimal list-inside leading-relaxed">
              {activeGuide.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>

          <p className="text-[11px] text-ink-subtle leading-relaxed">
            La confirmation sera affichée automatiquement ici et dans « Mes commandes » dès que
            votre transaction aura été vérifiée par Librairie Kœur.
          </p>
        </div>
      )}

      {/* Footer actions */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={onGoToOrders}
          className="flex-1 cursor-pointer rounded-xl bg-indigo-cta px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.98] transition-all duration-150 shadow-sm min-h-[46px]"
        >
          Suivre dans « Mes commandes »
        </button>
        <button
          type="button"
          onClick={onGoToStore}
          className="cursor-pointer rounded-xl border border-line bg-surface px-5 py-3 text-sm font-semibold text-navy hover:border-line-strong active:scale-[0.98] transition-all duration-150 min-h-[46px]"
        >
          Retour au catalogue
        </button>
      </div>
    </section>
  );
}
