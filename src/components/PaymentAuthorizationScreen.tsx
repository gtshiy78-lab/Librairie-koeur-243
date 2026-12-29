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

type DetailTab = 'instructions' | 'details';

function detectIndicativeOperator(phone: string): string {
  const prefix = phone.replace(/\D+/g, '').slice(0, 3);
  if (['097', '098', '099', '096'].includes(prefix)) return 'Airtel Money';
  if (['081', '082', '083'].includes(prefix)) return 'M-Pesa (Vodacom)';
  if (['080', '084', '085', '089'].includes(prefix)) return 'Orange Money';
  return 'Airtel Money';
}

function shortOperatorLabel(operator: string): string {
  if (operator.toLowerCase().includes('airtel')) return 'Airtel';
  if (operator.toLowerCase().includes('m-pesa') || operator.toLowerCase().includes('vodacom'))
    return 'M-Pesa';
  if (operator.toLowerCase().includes('orange')) return 'Orange';
  return operator;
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
  const [detailTab, setDetailTab] = useState<DetailTab>(
    order.status === 'pending_payment' ? 'instructions' : 'details',
  );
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

  // Automatically reveal the PDF download tab when payment is confirmed/expired/needs_review
  useEffect(() => {
    if (effectiveStatus !== 'pending_payment') {
      setDetailTab('details');
    }
  }, [effectiveStatus]);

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
    <section className="mx-auto max-w-[760px] px-2 sm:px-6 lg:px-8 pt-1.5 pb-1.5 sm:py-6 lg:py-8 space-y-1.5 sm:space-y-4">
      {/* Row 1: Compact navigation + title + currency flag */}
      <div className="flex items-center justify-between gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onGoToOrders}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-line bg-surface px-2 sm:px-3.5 py-1 sm:py-2 text-xs font-semibold text-navy hover:border-cobalt hover:bg-cobalt-soft/50 transition-colors min-h-[30px] sm:min-h-[38px] shrink-0"
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
          <span className="hidden min-[380px]:inline">Commandes</span>
        </button>

        <div className="min-w-0 text-center flex-1 leading-none">
          <h1 className="font-editorial text-[14px] min-[380px]:text-base sm:text-2xl font-extrabold text-navy leading-tight truncate">
            Autorisation de paiement
          </h1>
          <p className="text-[10px] sm:text-xs font-semibold text-ink-subtle tabular-nums truncate">
            Réf. <strong className="text-navy">{order.id}</strong>
          </p>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 sm:px-3 py-1 shrink-0 min-h-[30px] sm:min-h-[38px]">
          {order.currency === 'CDF' ? (
            <FlagCdfIcon className="h-3.5 w-5 sm:h-4.5 sm:w-6.5 rounded-[2px] shrink-0" />
          ) : (
            <FlagUsdIcon className="h-3.5 w-5 sm:h-4.5 sm:w-6.5 rounded-[2px] shrink-0" />
          )}
          <span className="text-[10px] sm:text-xs font-bold text-navy">{currencyLabel}</span>
        </div>
      </div>

      {/* Main compact payment card */}
      <div className="rounded-2xl border border-line bg-surface p-2 sm:p-5 shadow-[0_4px_18px_rgba(11,30,120,0.06)] space-y-1.5 sm:space-y-3.5">
        {/* Row 2: Real-time status banner */}
        <div
          role="status"
          aria-live="polite"
          className={`flex items-start gap-1.5 sm:gap-2 rounded-xl border px-2 sm:px-3.5 py-1.5 sm:py-2.5 text-[10.5px] sm:text-xs leading-tight sm:leading-snug ${statusConfig.boxClass}`}
        >
          <StatusIcon className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0 mt-0.5" strokeWidth={2.1} aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-bold mr-1">{statusConfig.label}.</span>
            <span>{statusConfig.message}</span>
          </div>
        </div>

        {/* Row 3 (PRIORITY — ALWAYS ABOVE COUNTDOWN): Exact Amount + Beneficiary & Copy button */}
        <div className="grid grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] sm:grid-cols-2 gap-1.5 sm:gap-3">
          {/* Amount & Currency Card */}
          <div className="rounded-xl border border-line bg-paper p-2 sm:p-4 flex flex-col justify-between min-w-0">
            <div>
              <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-wide text-ink-subtle leading-tight">
                Montant exact
              </p>
              <p className="mt-0.5 font-editorial text-[19px] min-[380px]:text-[22px] sm:text-3xl font-extrabold text-cobalt tabular-nums leading-none break-words">
                {formattedAmount}
              </p>
              <p className="mt-0.5 text-[10.5px] sm:text-xs font-semibold text-navy">
                Devise : {currencyLabel}
              </p>
            </div>
            <div className="mt-1.5 pt-1 border-t border-line/80 text-[10px] sm:text-xs text-ink-muted min-w-0">
              <div className="flex items-center gap-1 truncate tabular-nums">
                <Smartphone className="h-3 w-3 shrink-0 text-ink-subtle" aria-hidden="true" />
                <span className="truncate font-semibold text-navy">{order.payerPhone}</span>
              </div>
              {order.currency === 'USD' && order.payerName && (
                <p className="truncate font-medium text-ink" title={order.payerName}>
                  {order.payerName}
                </p>
              )}
            </div>
          </div>

          {/* Beneficiary & Copy Button Card */}
          <div className="rounded-xl border border-cobalt-border bg-cobalt-soft/45 p-2 sm:p-4 flex flex-col justify-between min-w-0 gap-1">
            <div className="min-w-0">
              <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-wide text-ink-subtle leading-tight truncate">
                Airtel Money
              </p>
              <p className="text-[12px] sm:text-base font-bold text-navy leading-tight truncate">
                {order.beneficiaryName}
              </p>
              <p className="font-editorial text-[17px] min-[380px]:text-[19px] sm:text-2xl font-extrabold text-navy tabular-nums leading-tight tracking-tight">
                {order.beneficiaryPhone}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyBeneficiary()}
              className={`w-full inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[10.5px] sm:text-xs font-semibold transition-all duration-150 active:scale-[0.96] min-h-[32px] sm:min-h-[38px] shadow-xs whitespace-nowrap ${
                copiedPhone
                  ? 'bg-success text-white'
                  : 'bg-indigo-cta text-white hover:bg-indigo-cta-hover'
              }`}
            >
              {copiedPhone ? (
                <>
                  <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                  <span>Copié !</span>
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

        {/* Row 4: Compact 20-minute countdown (strictly below beneficiary & copy button) */}
        {effectiveStatus === 'pending_payment' && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-cobalt-border bg-cobalt-soft/65 px-2.5 sm:px-3 py-1.5 sm:py-2.5">
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              <span className="inline-flex h-6 w-6 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-full bg-surface text-indigo-cta shadow-xs">
                <Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 leading-tight">
                <p className="text-[10px] sm:text-[11px] font-semibold text-ink-muted">
                  Valable {config.paymentWindowMinutes} min
                </p>
                {expiresAtClock && (
                  <p className="text-[9.5px] sm:text-[11px] text-ink-subtle tabular-nums truncate">
                    Exp. {expiresAtClock} (Lubumbashi)
                  </p>
                )}
              </div>
            </div>
            <span className="font-editorial text-[21px] min-[380px]:text-[24px] sm:text-3xl font-extrabold tracking-tight text-navy tabular-nums shrink-0 leading-none">
              {formatRemainingTime(remainingMs)}
            </span>
          </div>
        )}

        {/* Row 5: Compact tabbed panel (keeps Instructions & Book/PDF Download accessible without scrolling) */}
        <div className="rounded-xl border border-line bg-paper/70 overflow-hidden">
          <div className="grid grid-cols-2 border-b border-line bg-paper p-0.5 sm:p-1 gap-0.5 sm:gap-1">
            <button
              type="button"
              onClick={() => setDetailTab('instructions')}
              className={`cursor-pointer rounded-lg py-1 text-[10.5px] sm:text-xs font-bold transition-colors min-h-[28px] sm:min-h-[36px] ${
                detailTab === 'instructions'
                  ? 'bg-navy text-white shadow-xs'
                  : 'text-ink-muted hover:text-navy'
              }`}
            >
              Instructions
            </button>
            <button
              type="button"
              onClick={() => setDetailTab('details')}
              className={`cursor-pointer rounded-lg py-1 text-[10.5px] sm:text-xs font-bold transition-colors min-h-[28px] sm:min-h-[36px] ${
                detailTab === 'details'
                  ? 'bg-navy text-white shadow-xs'
                  : 'text-ink-muted hover:text-navy'
              }`}
            >
              {isUnlocked ? 'Télécharger PDF' : `Commande (${order.items.length})`}
            </button>
          </div>

          <div className="p-2 sm:p-4 bg-surface">
            {detailTab === 'instructions' ? (
              <div className="space-y-1.5 sm:space-y-3">
                {activeGuide && (
                  <>
                    <div className="grid grid-cols-3 gap-1 sm:gap-1.5">
                      {config.ussdGuides.map((guide) => {
                        const active = guide.operator === activeGuide.operator;
                        return (
                          <button
                            key={guide.operator}
                            type="button"
                            onClick={() => setSelectedOperator(guide.operator)}
                            className={`cursor-pointer rounded-lg px-1.5 py-1 text-[10.5px] sm:text-xs font-semibold transition-colors min-h-[28px] sm:min-h-[36px] truncate ${
                              active
                                ? 'bg-cobalt text-white shadow-xs'
                                : 'border border-line bg-paper text-ink-muted hover:text-navy hover:border-line-strong'
                            }`}
                          >
                            <span className="sm:hidden">{shortOperatorLabel(guide.operator)}</span>
                            <span className="hidden sm:inline">{guide.operator}</span>
                          </button>
                        );
                      })}
                    </div>

                    <ol className="space-y-0.5 sm:space-y-1 text-[10.5px] sm:text-[13px] text-ink list-decimal list-inside leading-[1.28] sm:leading-[1.4] rounded-lg border border-cobalt-border/80 bg-cobalt-soft/45 px-2 py-1.5 sm:p-3">
                      {activeGuide.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </>
                )}

                <p className="hidden min-[380px]:flex text-[10px] sm:text-[11px] text-ink-subtle leading-tight items-start gap-1">
                  <ShieldCheck className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0 text-success mt-0.5" aria-hidden="true" />
                  <span>
                    Confirmation automatique dans l&apos;application dès vérification du transfert.
                  </span>
                </p>
              </div>
            ) : (
              <div className="space-y-2 sm:space-y-3">
                <ul className="space-y-1.5">
                  {order.items.map((item) => (
                    <li
                      key={`${order.id}-${item.bookId}`}
                      className="flex items-center justify-between gap-2 rounded-lg bg-paper px-2.5 py-2 text-xs sm:text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-navy truncate">{item.title}</p>
                        <p className="text-[10px] sm:text-xs text-ink-muted truncate">
                          {item.author} · PDF
                        </p>
                      </div>
                      {isUnlocked ? (
                        <button
                          type="button"
                          disabled={busyBookId === item.bookId}
                          onClick={() => void handleDownloadPdf(item.bookId, item.title)}
                          className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-cta px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.97] transition-all duration-150 whitespace-nowrap min-h-[34px] shrink-0"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {busyBookId === item.bookId ? 'Préparation…' : 'Télécharger PDF'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-[11px] sm:text-xs font-bold text-ink-muted tabular-nums shrink-0">
                          {formatMoney(item.unitPrice, order.currency)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>

                {effectiveStatus === 'pending_payment' && (
                  <p className="text-[10px] sm:text-xs text-navy leading-snug rounded-lg border border-success-border bg-success-soft/60 px-2.5 py-2">
                    Votre demande de paiement est enregistrée. Vous pouvez maintenant envoyer
                    exactement <strong className="tabular-nums">{formattedAmount}</strong> (
                    {currencyLabel}) au numéro{' '}
                    <strong className="tabular-nums">{order.beneficiaryPhone}</strong>, au nom de{' '}
                    <strong>{order.beneficiaryName}</strong>. Effectuez le paiement dans les{' '}
                    {config.paymentWindowMinutes} minutes.
                  </p>
                )}

                <div className="hidden sm:flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted border-t border-line pt-2">
                  <span>
                    Numéro déclaré : <strong className="text-navy tabular-nums">{order.payerPhone}</strong>
                    {order.currency === 'USD' && order.payerName ? ` · ${order.payerName}` : ''}
                  </span>
                  <span>
                    Statut : <strong className="text-navy">{statusConfig.label}</strong>
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop footer actions (mobile uses permanent compact bottom nav + top back button) */}
      <div className="hidden md:flex gap-3">
        <button
          type="button"
          onClick={onGoToOrders}
          className="flex-1 cursor-pointer rounded-xl bg-indigo-cta px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.98] transition-all duration-150 shadow-sm min-h-[44px]"
        >
          Suivre dans « Mes commandes »
        </button>
        <button
          type="button"
          onClick={onGoToStore}
          className="cursor-pointer rounded-xl border border-line bg-surface px-5 py-3 text-sm font-semibold text-navy hover:border-line-strong active:scale-[0.98] transition-all duration-150 min-h-[44px]"
        >
          Retour au catalogue
        </button>
      </div>
    </section>
  );
}
