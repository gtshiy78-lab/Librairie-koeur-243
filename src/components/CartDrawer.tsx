import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Smartphone,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  Book,
  CartItem,
  OrderRecord,
  PaymentCurrency,
  PublicAppConfig,
  UserProfile,
} from '../types';
import {
  convertCdfToUsd,
  formatMoney,
  formatRemainingTime,
  normalizeName,
  validateDrcPhone,
} from '../utils/crypto';
import { BookCover } from './BookCover';
import { FlagCdfIcon, FlagUsdIcon } from './BrandMark';

interface CartDrawerProps {
  open: boolean;
  items: CartItem[];
  books: Book[];
  config: PublicAppConfig;
  isAuthenticated: boolean;
  userProfile: UserProfile | null;
  onClose: () => void;
  onRequireAuth: (message: string) => void;
  onRemoveItem: (bookId: string, edition: CartItem['edition']) => void;
  onCreateLockedOrder: (params: {
    currency: PaymentCurrency;
    payerPhone: string;
    payerName?: string;
    creditApplied: number;
    subtotal: number;
    amountDue: number;
    items: Array<{
      bookId: string;
      title: string;
      author: string;
      publisher: string;
      year: number;
      unitPrice: number;
    }>;
  }) => Promise<OrderRecord>;
  onGoToOrders: () => void;
  onExpireOrder: (orderId: string) => Promise<void>;
  smsDispatchByOrder?: Record<string, { status: string; message?: string }>;
}

type DrawerStep = 'bag' | 'payment' | 'instructions';

export function CartDrawer({
  open,
  items,
  books,
  config,
  isAuthenticated,
  userProfile,
  onClose,
  onRequireAuth,
  onRemoveItem,
  onCreateLockedOrder,
  onGoToOrders,
  onExpireOrder,
  smsDispatchByOrder = {},
}: CartDrawerProps) {
  const [step, setStep] = useState<DrawerStep>('bag');
  const [currency, setCurrency] = useState<PaymentCurrency>('CDF');
  const [payerPhone, setPayerPhone] = useState('');
  const [payerName, setPayerName] = useState('');
  const [applyCredit, setApplyCredit] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [lockedOrder, setLockedOrder] = useState<OrderRecord | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [removingId, setRemovingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (userProfile?.phone && !payerPhone) {
      setPayerPhone(userProfile.phone);
    }
  }, [userProfile?.phone, payerPhone]);

  // Reset to bag view when opening with new cart unless viewing active instructions
  useEffect(() => {
    if (open && step === 'instructions' && !lockedOrder) {
      setStep('bag');
    }
  }, [open, step, lockedOrder]);

  // 20-minute live countdown ticker
  useEffect(() => {
    if (!open || step !== 'instructions' || !lockedOrder) return;
    const interval = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= lockedOrder.expiresAtMs && lockedOrder.status === 'pending_payment') {
        void onExpireOrder(lockedOrder.id);
        setLockedOrder((prev) => (prev ? { ...prev, status: 'expired' } : prev));
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [open, step, lockedOrder, onExpireOrder]);

  const enrichedItems = useMemo(() => {
    const seen = new Set<string>();
    const result: Array<CartItem & { book: Book }> = [];
    for (const item of items) {
      if (seen.has(item.bookId)) continue;
      const book = books.find((b) => b.id === item.bookId);
      if (book) {
        seen.add(item.bookId);
        result.push({ ...item, book });
      }
    }
    return result;
  }, [items, books]);

  const subtotalCdf = enrichedItems.reduce(
    (sum, item) => sum + item.book.priceCdf,
    0,
  );
  const subtotalUsd = convertCdfToUsd(subtotalCdf, config.usdToCdfRate);
  const subtotal = currency === 'CDF' ? subtotalCdf : subtotalUsd;

  const availableCredit =
    currency === 'USD'
      ? userProfile?.creditUsd || 0
      : userProfile?.creditCdf || 0;

  const creditApplied = applyCredit ? Math.min(availableCredit, subtotal) : 0;
  const amountDue = Math.max(0, subtotal - creditApplied);

  const phoneValidation = payerPhone
    ? validateDrcPhone(payerPhone, config.supportedPrefixes)
    : null;

  if (!open) return null;

  const handleProceedToPayment = () => {
    if (enrichedItems.length === 0) return;
    if (!isAuthenticated) {
      onRequireAuth('Connectez-vous pour valider votre commande. Votre panier est conservé.');
      return;
    }
    setErrorMsg('');
    setStep('payment');
  };

  const handleSubmitOrder = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg('');

    if (!isAuthenticated) {
      onRequireAuth('Connectez-vous pour finaliser votre paiement.');
      return;
    }

    const cleanedPhone = payerPhone.replace(/\s+/g, '');
    const phoneCheck = validateDrcPhone(cleanedPhone, config.supportedPrefixes);
    if (!phoneCheck.valid) {
      setErrorMsg(phoneCheck.error || 'Numéro Mobile Money invalide.');
      return;
    }

    // Strict currency-specific validation:
    // USD requires exact payerName; CDF must NOT ask for payerName.
    if (currency === 'USD' && payerName.trim().length < 2) {
      setErrorMsg(
        'En dollars américains (USD), le nom exact du titulaire du compte Mobile Money est obligatoire.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const normalizedPayerName = currency === 'USD' ? normalizeName(payerName) : undefined;
      const created = await onCreateLockedOrder({
        currency,
        payerPhone: cleanedPhone,
        ...(currency === 'USD' && normalizedPayerName ? { payerName: normalizedPayerName } : {}),
        creditApplied,
        subtotal,
        amountDue,
        items: enrichedItems.map((entry) => ({
          bookId: entry.bookId,
          title: entry.book.title,
          author: entry.book.author,
          publisher: entry.book.publisher,
          year: entry.book.year,
          unitPrice:
            currency === 'CDF'
              ? entry.book.priceCdf
              : convertCdfToUsd(entry.book.priceCdf, config.usdToCdfRate),
        })),
      });
      setLockedOrder(created);
      setNowMs(Date.now());
      setStep('instructions');
      setPayerName('');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Impossible de créer la commande. Réessayez.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const remainingMs = lockedOrder ? lockedOrder.expiresAtMs - nowMs : 0;
  const isExpired = Boolean(lockedOrder && (lockedOrder.status === 'expired' || remainingMs <= 0));

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-ink/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Panier et commande Mobile Money"
      onClick={onClose}
    >
      <aside
        className="animate-drawer-enter flex h-full w-full max-w-[490px] flex-col bg-paper sm:rounded-l-2xl overflow-hidden shadow-2xl border-l border-line"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line bg-surface px-4 sm:px-6 py-3.5 sm:py-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {step === 'payment' && (
              <button
                type="button"
                aria-label="Retour au panier"
                onClick={() => {
                  setErrorMsg('');
                  setStep('bag');
                }}
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-paper text-navy hover:bg-cobalt-soft transition-colors"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={1.9} />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="font-editorial text-xl sm:text-2xl font-bold text-navy truncate">
                {step === 'bag'
                  ? 'Mon panier'
                  : step === 'payment'
                    ? 'Validation de commande'
                    : 'Instructions de paiement'}
              </h2>
              <p className="text-xs text-ink-subtle tabular-nums truncate">
                {step === 'bag' && `${enrichedItems.length} livre(s) sélectionné(s)`}
                {step === 'payment' && 'La commande sera verrouillée après validation.'}
                {step === 'instructions' && lockedOrder && `Commande ${lockedOrder.id}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panier"
            className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-line bg-paper text-ink-muted hover:border-line-strong hover:text-navy transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5">
          {step === 'bag' && (
            <>
              {enrichedItems.length === 0 ? (
                <div className="rounded-2xl border border-line bg-surface px-6 py-16 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                  <p className="font-editorial text-2xl font-bold text-navy">
                    Votre panier est vide
                  </p>
                  <p className="mt-2 text-sm text-ink-muted">
                    Ajoutez « Comment prier » (1 000 FC) pour activer le bouton « Acheter ».
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {enrichedItems.map((entry) => {
                    const isRemoving = removingId === entry.bookId;
                    return (
                    <div
                      key={entry.bookId}
                      className={`flex gap-3 sm:gap-4 rounded-xl border border-line bg-surface p-3 sm:p-3.5 shadow-[0_2px_8px_rgba(11,30,120,0.04)] transition-all duration-200 ${
                        isRemoving ? 'opacity-0 translate-x-3 scale-[0.98]' : 'opacity-100'
                      }`}
                    >
                      <div className="w-14 sm:w-16 shrink-0">
                        <BookCover book={entry.book} size="thumb" />
                      </div>
                      <div className="flex flex-1 min-w-0 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="font-editorial text-[15px] sm:text-base font-bold leading-tight text-navy line-clamp-2 sm:truncate break-words">
                              {entry.book.title}
                            </h3>
                            <button
                              type="button"
                              disabled={isRemoving}
                              aria-label={`Retirer ${entry.book.title}`}
                              onClick={() => {
                                if (isRemoving) return;
                                setRemovingId(entry.bookId);
                                window.setTimeout(() => {
                                  onRemoveItem(entry.bookId, entry.edition);
                                  setRemovingId(null);
                                }, 180);
                              }}
                              className="cursor-pointer inline-flex h-9 w-9 -mr-1.5 -mt-1 items-center justify-center rounded-lg text-ink-subtle hover:bg-[#fee2e2] hover:text-[#b91c1c] active:scale-[0.92] transition-all duration-150 shrink-0"
                            >
                              <Trash2 className="h-4 w-4" strokeWidth={1.7} />
                            </button>
                          </div>
                          <p className="text-xs text-ink-muted mt-0.5 truncate">
                            {entry.book.author} · PDF numérique
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-end gap-3">
                          <div className="text-right tabular-nums">
                            <div className="text-sm font-bold text-navy">
                              {formatMoney(entry.book.priceCdf, 'CDF')}
                            </div>
                            <div className="text-[11px] font-medium text-ink-subtle">
                              {formatMoney(
                                convertCdfToUsd(entry.book.priceCdf, config.usdToCdfRate),
                                'USD',
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {step === 'payment' && (
            <form id="mm-checkout-form" onSubmit={handleSubmitOrder} className="space-y-4">
              {/* Step 1: Currency selector (Screen 4 — CDF first, distinct forms) */}
              <div className="rounded-2xl border border-line bg-surface p-4 shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                <span className="block text-xs font-bold text-navy mb-3">
                  1. Choisissez votre devise de paiement
                </span>
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('CDF');
                      setPayerName('');
                      setErrorMsg('');
                    }}
                    className={`w-full cursor-pointer rounded-xl border-2 px-3 sm:px-4 py-3 text-left transition-colors flex items-center justify-between gap-2.5 sm:gap-3 min-h-[60px] ${
                      currency === 'CDF'
                        ? 'border-success bg-success-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                      <FlagCdfIcon className="h-5 w-8 sm:h-6 sm:w-9 shrink-0 rounded-[3px] shadow-xs" />
                      <div className="min-w-0">
                        <div className="text-[13px] sm:text-sm font-bold text-navy leading-tight">
                          Francs congolais (CDF)
                        </div>
                        <div
                          className={`text-[11px] font-semibold mt-0.5 ${
                            currency === 'CDF' ? 'text-success' : 'text-ink-subtle'
                          }`}
                        >
                          Nom non demandé
                        </div>
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-[13px] sm:text-sm font-bold text-navy whitespace-nowrap">
                        {formatMoney(subtotalCdf, 'CDF')}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('USD');
                      setErrorMsg('');
                    }}
                    className={`w-full cursor-pointer rounded-xl border-2 px-3 sm:px-4 py-3 text-left transition-colors flex items-center justify-between gap-2.5 sm:gap-3 min-h-[60px] ${
                      currency === 'USD'
                        ? 'border-cobalt bg-cobalt-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                      <FlagUsdIcon className="h-5 w-8 sm:h-6 sm:w-9 shrink-0 rounded-[3px] shadow-xs" />
                      <div className="min-w-0">
                        <div className="text-[13px] sm:text-sm font-bold text-navy leading-tight">
                          Dollars américains (USD)
                        </div>
                        <div
                          className={`text-[11px] font-semibold mt-0.5 ${
                            currency === 'USD' ? 'text-cobalt' : 'text-ink-subtle'
                          }`}
                        >
                          Nom obligatoire
                        </div>
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-[13px] sm:text-sm font-bold text-navy whitespace-nowrap">
                        {formatMoney(subtotalUsd, 'USD')}
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              {/* Client Credit option if balance > 0 */}
              {availableCredit > 0 && (
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-cobalt-border bg-cobalt-soft/60 p-3.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={applyCredit}
                    onChange={(e) => setApplyCredit(e.target.checked)}
                    className="mt-0.5 accent-cobalt"
                  />
                  <div>
                    <span className="font-bold text-navy">
                      Utiliser mon crédit disponible ({formatMoney(availableCredit, currency)})
                    </span>
                    <p className="mt-0.5 text-ink-muted">
                      Déduit automatiquement du total ; vous complétez la différence par Mobile
                      Money si nécessaire.
                    </p>
                  </div>
                </label>
              )}

              {/* Screen 5: Distinct tinted payment form container */}
              {currency === 'CDF' ? (
                <div className="rounded-2xl border border-success-border bg-success-soft/75 p-4 space-y-3">
                  <div className="flex items-center gap-2.5">
                    <FlagCdfIcon className="h-5 w-7 rounded-[2px] shrink-0" />
                    <div>
                      <p className="text-sm font-bold text-navy">Paiement en CDF</p>
                      <p className="text-[11px] text-ink-muted">
                        Seulement le numéro Mobile Money est requis.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="mm-phone" className="block text-xs font-semibold text-navy mb-1.5">
                      2. Numéro Mobile Money (10 chiffres, commence par 0)
                    </label>
                    <div className="relative">
                      <Smartphone
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                        aria-hidden="true"
                      />
                      <input
                        id="mm-phone"
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={payerPhone}
                        onChange={(e) => setPayerPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        placeholder="Ex. 0991234567"
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-base sm:text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums min-h-[44px]"
                      />
                    </div>
                    {phoneValidation?.valid && (
                      <p className="mt-1.5 text-[11px] text-ink-muted leading-relaxed">
                        {phoneValidation.warning}
                      </p>
                    )}
                    {phoneValidation && !phoneValidation.valid && payerPhone.length > 0 && (
                      <p className="mt-1.5 text-[11px] font-semibold text-[#b91c1c]">
                        {phoneValidation.error}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-cobalt-border bg-cobalt-soft/80 p-4 space-y-3.5">
                  <div className="flex items-center gap-2.5">
                    <FlagUsdIcon className="h-5 w-7 rounded-[2px] shrink-0" />
                    <div>
                      <p className="text-sm font-bold text-navy">Paiement en USD</p>
                      <p className="text-[11px] text-ink-muted">
                        Numéro et nom exact du titulaire requis.
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#f2c97d] bg-pending-soft/80 p-3 text-xs text-[#78350f] leading-relaxed flex gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-pending" aria-hidden="true" />
                    <p>
                      Veuillez saisir le nom exact du titulaire du compte Mobile Money. Respectez
                      l&apos;orthographe, l&apos;ordre des noms et les espaces. Toute différence
                      peut empêcher la reconnaissance automatique de votre paiement.
                    </p>
                  </div>

                  <div>
                    <label htmlFor="mm-phone" className="block text-xs font-semibold text-navy mb-1.5">
                      2. Numéro Mobile Money (10 chiffres, commence par 0)
                    </label>
                    <div className="relative">
                      <Smartphone
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                        aria-hidden="true"
                      />
                      <input
                        id="mm-phone"
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={payerPhone}
                        onChange={(e) => setPayerPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        placeholder="Ex. 0991234567"
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-base sm:text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums min-h-[44px]"
                      />
                    </div>
                    {phoneValidation?.valid && (
                      <p className="mt-1.5 text-[11px] text-ink-muted leading-relaxed">
                        {phoneValidation.warning}
                      </p>
                    )}
                    {phoneValidation && !phoneValidation.valid && payerPhone.length > 0 && (
                      <p className="mt-1.5 text-[11px] font-semibold text-[#b91c1c]">
                        {phoneValidation.error}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="mm-payer-name"
                      className="block text-xs font-semibold text-navy mb-1.5"
                    >
                      3. Nom exact du titulaire du compte Mobile Money
                    </label>
                    <div className="relative">
                      <UserCheck
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                        aria-hidden="true"
                      />
                      <input
                        id="mm-payer-name"
                        type="text"
                        value={payerName}
                        onChange={(e) => setPayerName(e.target.value.toUpperCase())}
                        placeholder="EX. JEAN MBUYI"
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-base sm:text-sm uppercase text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none min-h-[44px]"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Beneficiary reminder */}
              <div className="rounded-xl border border-line bg-surface p-3.5 sm:p-4 text-xs text-ink-muted space-y-1.5">
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span>Opérateur principal</span>
                  <strong className="text-navy">Airtel Money</strong>
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span>Bénéficiaire prévu</span>
                  <strong className="text-navy break-words">{config.beneficiaryName}</strong>
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span>Numéro de réception</span>
                  <strong className="text-navy tabular-nums">{config.beneficiaryPhone}</strong>
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span>Délai de paiement</span>
                  <strong className="text-navy">{config.paymentWindowMinutes} minutes</strong>
                </div>
              </div>

              {errorMsg && (
                <p
                  role="alert"
                  className="rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-xs font-semibold text-[#b91c1c] leading-relaxed"
                >
                  {errorMsg}
                </p>
              )}
            </form>
          )}

          {step === 'instructions' && lockedOrder && (
            <div className="space-y-4">
              {isExpired ? (
                <div className="rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-5 text-center text-sm text-[#991b1b]">
                  <p className="font-bold">Session de paiement expirée</p>
                  <p className="mt-1.5 text-xs leading-relaxed">
                    Le délai de {config.paymentWindowMinutes} minutes est écoulé sans confirmation.
                    Veuillez recommencer une nouvelle commande pour générer une session active.
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl border border-cobalt-border bg-surface p-5 text-center shadow-[0_2px_10px_rgba(11,30,120,0.05)]">
                  <div className="inline-flex items-center justify-center gap-2 text-navy">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-cobalt-soft text-indigo-cta">
                      <Clock className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="font-editorial text-3xl sm:text-4xl font-extrabold tracking-tight text-navy tabular-nums">
                      {formatRemainingTime(remainingMs)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-ink-muted">
                    Temps restant · commande verrouillée (montant non modifiable)
                  </p>
                </div>
              )}

              <div className="rounded-2xl border border-line bg-surface p-4 sm:p-5 space-y-3 text-sm shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                {(() => {
                  const smsState =
                    smsDispatchByOrder[lockedOrder.id] || {
                      status: lockedOrder.smsInstructionsStatus || 'queued',
                    };
                  const isSmsConfirmed = smsState.status === 'sms_sent';
                  const isWebhookSent =
                    smsState.status === 'webhook_dispatched' ||
                    smsState.status === 'macrodroid_received' ||
                    smsState.status === 'sent';
                  const isFailed = smsState.status === 'failed';

                  const bannerClass = isSmsConfirmed
                    ? 'bg-success-soft text-success border border-success-border'
                    : isFailed
                      ? 'bg-[#fef2f2] text-[#991b1b] border border-[#fecaca]'
                      : isWebhookSent
                        ? 'bg-cobalt-soft text-cobalt border border-cobalt-border'
                        : 'bg-pending-soft text-[#78350f] border border-[#f2c97d]';

                  const label = isSmsConfirmed
                    ? 'Commande enregistrée · SMS d’instructions confirmé envoyé'
                    : smsState.status === 'macrodroid_received'
                      ? 'Commande enregistrée · demande reçue par MacroDroid (envoi en cours)'
                      : isWebhookSent
                        ? 'Commande enregistrée · demande SMS transmise au webhook (confirmation téléphone en attente)'
                        : isFailed
                          ? 'Commande enregistrée · échec de la demande SMS (utilisez les instructions ci-dessous)'
                          : 'Commande enregistrée · demande SMS en attente d’envoi';

                  return (
                    <div
                      className={`flex items-start sm:items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-center leading-snug ${bannerClass}`}
                    >
                      {isSmsConfirmed ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                      ) : isFailed ? (
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                      ) : (
                        <Clock className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                      )}
                      <span>{label}</span>
                    </div>
                  );
                })()}

                <div className="text-center py-1">
                  <p className="text-xs text-ink-subtle">Envoyez exactement :</p>
                  <p className="mt-0.5 font-editorial text-2xl sm:text-3xl font-extrabold text-cobalt tabular-nums">
                    {formatMoney(lockedOrder.amountDue, lockedOrder.currency)}
                  </p>
                </div>

                <div className="space-y-1.5 border-t border-line pt-3 text-xs text-ink-muted">
                  <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                    <span>Bénéficiaire</span>
                    <span className="font-bold text-navy break-words">{lockedOrder.beneficiaryName}</span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                    <span>Numéro Mobile Money</span>
                    <span className="font-bold text-navy tabular-nums">
                      {lockedOrder.beneficiaryPhone}
                    </span>
                  </div>
                  {lockedOrder.payerName && (
                    <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                      <span>Titulaire déclaré (USD)</span>
                      <span className="font-bold text-navy break-words">{lockedOrder.payerName}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                    <span>Votre numéro</span>
                    <span className="font-semibold text-ink tabular-nums">
                      {lockedOrder.payerPhone}
                    </span>
                  </div>
                </div>
              </div>

              {/* USSD Guide */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-navy px-1">
                  Étapes USSD (codes à vérifier auprès des opérateurs avant production)
                </h3>
                {config.ussdGuides.map((guide) => (
                  <div
                    key={guide.operator}
                    className="rounded-xl border border-cobalt-border bg-cobalt-soft/65 p-3.5"
                  >
                    <p className="text-xs font-bold text-navy">{guide.operator}</p>
                    <ol className="mt-1.5 space-y-1 text-[11px] text-ink-muted list-decimal list-inside leading-relaxed">
                      {guide.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>

              <p className="text-xs text-ink-muted leading-relaxed text-center px-2">
                Dès confirmation effective de votre paiement, un{' '}
                <strong className="text-navy">code de validation à 6 chiffres</strong> vous sera
                envoyé par SMS pour débloquer le téléchargement PDF dans « Mes commandes ».
              </p>

              <button
                type="button"
                onClick={() => {
                  setStep('bag');
                  setLockedOrder(null);
                  onClose();
                  onGoToOrders();
                }}
                className="w-full cursor-pointer rounded-xl bg-indigo-cta px-5 py-3.5 text-sm font-semibold text-white hover:bg-indigo-cta-hover active:scale-[0.98] transition-all duration-150 shadow-sm min-h-[46px]"
              >
                Suivre ma commande
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        {step !== 'instructions' && (
          <div className="border-t border-line bg-surface px-4 sm:px-6 py-3.5 sm:py-4 pb-[calc(0.875rem+env(safe-area-inset-bottom))] space-y-3 shadow-[0_-4px_14px_rgba(11,30,120,0.04)]">
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between items-baseline text-ink-muted text-xs tabular-nums gap-3">
                <span>{step === 'bag' ? 'Total estimé' : 'Sous-total'}</span>
                <span className={step === 'bag' ? 'text-right' : ''}>
                  {step === 'bag' ? (
                    <>
                      <strong className="text-base font-extrabold text-navy block">
                        {formatMoney(subtotalCdf, 'CDF')}
                      </strong>
                      <span className="text-[11px] text-ink-subtle">
                        {formatMoney(subtotalUsd, 'USD')}
                      </span>
                    </>
                  ) : (
                    formatMoney(subtotal, currency)
                  )}
                </span>
              </div>
              {step === 'payment' && creditApplied > 0 && (
                <div className="flex justify-between text-success font-medium text-xs tabular-nums gap-3">
                  <span>Crédit appliqué</span>
                  <span>- {formatMoney(creditApplied, currency)}</span>
                </div>
              )}
              {step === 'payment' && (
                <div className="flex justify-between border-t border-line pt-2 font-bold text-navy tabular-nums gap-3">
                  <span>Net à payer</span>
                  <span className="text-base">{formatMoney(amountDue, currency)}</span>
                </div>
              )}
            </div>

            {step === 'bag' ? (
              <button
                type="button"
                disabled={enrichedItems.length === 0}
                onClick={handleProceedToPayment}
                className="w-full inline-flex items-center justify-center gap-2 cursor-pointer rounded-xl bg-indigo-cta px-5 py-3.5 text-sm font-semibold text-white transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-line-strong disabled:text-ink-subtle shadow-sm min-h-[48px]"
              >
                <CreditCard className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Acheter</span>
              </button>
            ) : (
              <div className="flex flex-col-reverse min-[400px]:flex-row gap-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg('');
                    setStep('bag');
                  }}
                  className="cursor-pointer rounded-xl border border-line bg-paper px-4 py-3 text-sm font-semibold text-navy hover:border-line-strong active:scale-[0.97] transition-all duration-150 min-h-[46px]"
                >
                  Retour
                </button>
                <button
                  type="submit"
                  form="mm-checkout-form"
                  disabled={submitting}
                  className="flex-1 cursor-pointer rounded-xl bg-indigo-cta px-4 sm:px-5 py-3 text-sm font-semibold text-white transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.98] disabled:opacity-60 shadow-sm min-h-[46px] leading-tight text-center"
                >
                  {submitting
                    ? 'Validation…'
                    : `Valider la commande (${formatMoney(amountDue, currency)})`}
                </button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
