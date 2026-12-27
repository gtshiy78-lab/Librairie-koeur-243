import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Minus,
  Plus,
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
  convertUsdToCdf,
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
  onUpdateQuantity: (bookId: string, edition: CartItem['edition'], delta: number) => void;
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
      quantity: number;
      unitPrice: number;
    }>;
  }) => Promise<OrderRecord>;
  onGoToOrders: () => void;
  onExpireOrder: (orderId: string) => Promise<void>;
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
  onUpdateQuantity,
  onRemoveItem,
  onCreateLockedOrder,
  onGoToOrders,
  onExpireOrder,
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
    return items
      .map((item) => {
        const book = books.find((b) => b.id === item.bookId);
        return book ? { ...item, book } : null;
      })
      .filter((entry): entry is CartItem & { book: Book } => entry !== null);
  }, [items, books]);

  const subtotalUsd = enrichedItems.reduce(
    (sum, item) => sum + item.unitPriceUsd * item.quantity,
    0,
  );
  const subtotal =
    currency === 'USD' ? subtotalUsd : convertUsdToCdf(subtotalUsd, config.usdToCdfRate);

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
          quantity: entry.quantity,
          unitPrice:
            currency === 'USD'
              ? entry.unitPriceUsd
              : convertUsdToCdf(entry.unitPriceUsd, config.usdToCdfRate),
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
        <div className="flex items-center justify-between border-b border-line bg-surface px-5 sm:px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            {step === 'payment' && (
              <button
                type="button"
                aria-label="Retour au panier"
                onClick={() => {
                  setErrorMsg('');
                  setStep('bag');
                }}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-paper text-navy hover:bg-cobalt-soft transition-colors"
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
              <p className="text-xs text-ink-subtle tabular-nums">
                {step === 'bag' && `${enrichedItems.reduce((s, i) => s + i.quantity, 0)} livre(s) sélectionné(s)`}
                {step === 'payment' && 'La commande sera verrouillée après validation.'}
                {step === 'instructions' && lockedOrder && `Commande ${lockedOrder.id}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panier"
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-line bg-paper text-ink-muted hover:border-line-strong hover:text-navy transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5">
          {step === 'bag' && (
            <>
              {enrichedItems.length === 0 ? (
                <div className="rounded-2xl border border-line bg-surface px-6 py-16 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                  <p className="font-editorial text-2xl font-bold text-navy">
                    Votre panier est vide
                  </p>
                  <p className="mt-2 text-sm text-ink-muted">
                    Sélectionnez un ou plusieurs livres PDF pour activer le bouton « Acheter ».
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {enrichedItems.map((entry) => (
                    <div
                      key={`${entry.bookId}-${entry.edition}`}
                      className="flex gap-4 rounded-xl border border-line bg-surface p-3.5 shadow-[0_2px_8px_rgba(11,30,120,0.04)]"
                    >
                      <div className="w-16 shrink-0">
                        <BookCover book={entry.book} size="thumb" />
                      </div>
                      <div className="flex flex-1 min-w-0 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="font-editorial text-base font-bold leading-tight text-navy truncate">
                              {entry.book.title}
                            </h3>
                            <button
                              type="button"
                              aria-label={`Retirer ${entry.book.title}`}
                              onClick={() => onRemoveItem(entry.bookId, entry.edition)}
                              className="cursor-pointer rounded-lg p-1.5 text-ink-subtle hover:bg-[#fee2e2] hover:text-[#b91c1c] transition-colors shrink-0"
                            >
                              <Trash2 className="h-4 w-4" strokeWidth={1.7} />
                            </button>
                          </div>
                          <p className="text-xs text-ink-muted mt-0.5 truncate">
                            {entry.book.author} · PDF numérique
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-3">
                          <div className="inline-flex items-center rounded-lg border border-line bg-paper overflow-hidden">
                            <button
                              type="button"
                              aria-label="Diminuer la quantité"
                              onClick={() => onUpdateQuantity(entry.bookId, entry.edition, -1)}
                              className="cursor-pointer h-8 w-8 inline-flex items-center justify-center text-navy hover:bg-cobalt-soft transition-colors"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="px-3 text-xs font-bold text-navy tabular-nums">
                              {entry.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label="Augmenter la quantité"
                              onClick={() => onUpdateQuantity(entry.bookId, entry.edition, 1)}
                              className="cursor-pointer h-8 w-8 inline-flex items-center justify-center text-navy hover:bg-cobalt-soft transition-colors"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="text-right tabular-nums">
                            <div className="text-sm font-bold text-navy">
                              {formatMoney(
                                convertUsdToCdf(entry.unitPriceUsd * entry.quantity, config.usdToCdfRate),
                                'CDF',
                              )}
                            </div>
                            <div className="text-[11px] font-medium text-ink-subtle">
                              {formatMoney(entry.unitPriceUsd * entry.quantity, 'USD')}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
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
                    className={`w-full cursor-pointer rounded-xl border-2 px-4 py-3 text-left transition-colors flex items-center justify-between gap-3 ${
                      currency === 'CDF'
                        ? 'border-success bg-success-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <FlagCdfIcon className="h-6 w-9 shrink-0 rounded-[3px] shadow-xs" />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-navy">
                          Francs congolais (CDF)
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            currency === 'CDF' ? 'text-success' : 'text-ink-subtle'
                          }`}
                        >
                          Nom non demandé
                        </div>
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-sm font-bold text-navy">
                        {formatMoney(convertUsdToCdf(subtotalUsd, config.usdToCdfRate), 'CDF')}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('USD');
                      setErrorMsg('');
                    }}
                    className={`w-full cursor-pointer rounded-xl border-2 px-4 py-3 text-left transition-colors flex items-center justify-between gap-3 ${
                      currency === 'USD'
                        ? 'border-cobalt bg-cobalt-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <FlagUsdIcon className="h-6 w-9 shrink-0 rounded-[3px] shadow-xs" />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-navy">
                          Dollars américains (USD)
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            currency === 'USD' ? 'text-cobalt' : 'text-ink-subtle'
                          }`}
                        >
                          Nom obligatoire
                        </div>
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-sm font-bold text-navy">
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums"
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums"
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3.5 py-2.5 text-sm uppercase text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Beneficiary reminder */}
              <div className="rounded-xl border border-line bg-surface p-4 text-xs text-ink-muted space-y-1.5">
                <div className="flex justify-between gap-3">
                  <span>Opérateur principal</span>
                  <strong className="text-navy">Airtel Money</strong>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Bénéficiaire prévu</span>
                  <strong className="text-navy">{config.beneficiaryName}</strong>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Numéro de réception</span>
                  <strong className="text-navy tabular-nums">{config.beneficiaryPhone}</strong>
                </div>
                <div className="flex justify-between gap-3">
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
                    <span className="font-editorial text-4xl font-extrabold tracking-tight text-navy tabular-nums">
                      {formatRemainingTime(remainingMs)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-ink-muted">
                    Temps restant · commande verrouillée (montant non modifiable)
                  </p>
                </div>
              )}

              <div className="rounded-2xl border border-line bg-surface p-5 space-y-3 text-sm shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                <div className="flex items-center justify-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-success text-xs font-semibold">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Commande enregistrée · instructions transmises par SMS</span>
                </div>

                <div className="text-center py-1">
                  <p className="text-xs text-ink-subtle">Envoyez exactement :</p>
                  <p className="mt-0.5 font-editorial text-3xl font-extrabold text-cobalt tabular-nums">
                    {formatMoney(lockedOrder.amountDue, lockedOrder.currency)}
                  </p>
                </div>

                <div className="space-y-1.5 border-t border-line pt-3 text-xs text-ink-muted">
                  <div className="flex justify-between gap-3">
                    <span>Bénéficiaire</span>
                    <span className="font-bold text-navy">{lockedOrder.beneficiaryName}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span>Numéro Mobile Money</span>
                    <span className="font-bold text-navy tabular-nums">
                      {lockedOrder.beneficiaryPhone}
                    </span>
                  </div>
                  {lockedOrder.payerName && (
                    <div className="flex justify-between gap-3">
                      <span>Titulaire déclaré (USD)</span>
                      <span className="font-bold text-navy">{lockedOrder.payerName}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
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
                className="w-full cursor-pointer rounded-xl bg-indigo-cta px-5 py-3.5 text-sm font-semibold text-white hover:bg-indigo-cta-hover transition-colors shadow-sm min-h-[46px]"
              >
                Suivre ma commande
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        {step !== 'instructions' && (
          <div className="border-t border-line bg-surface px-5 sm:px-6 py-4 space-y-3.5 shadow-[0_-4px_14px_rgba(11,30,120,0.04)]">
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between items-baseline text-ink-muted text-xs tabular-nums">
                <span>{step === 'bag' ? 'Total estimé' : 'Sous-total'}</span>
                <span className={step === 'bag' ? 'text-right' : ''}>
                  {step === 'bag' ? (
                    <>
                      <strong className="text-base font-extrabold text-navy block">
                        {formatMoney(convertUsdToCdf(subtotalUsd, config.usdToCdfRate), 'CDF')}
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
                <div className="flex justify-between text-success font-medium text-xs tabular-nums">
                  <span>Crédit appliqué</span>
                  <span>- {formatMoney(creditApplied, currency)}</span>
                </div>
              )}
              {step === 'payment' && (
                <div className="flex justify-between border-t border-line pt-2 font-bold text-navy tabular-nums">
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
                className="w-full inline-flex items-center justify-center gap-2 cursor-pointer rounded-xl bg-indigo-cta px-5 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-cta-hover disabled:cursor-not-allowed disabled:bg-line-strong disabled:text-ink-subtle shadow-sm min-h-[46px]"
              >
                <CreditCard className="h-4 w-4" aria-hidden="true" />
                <span>Acheter</span>
              </button>
            ) : (
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg('');
                    setStep('bag');
                  }}
                  className="cursor-pointer rounded-xl border border-line bg-paper px-4 py-3 text-sm font-semibold text-navy hover:border-line-strong min-h-[46px]"
                >
                  Retour
                </button>
                <button
                  type="submit"
                  form="mm-checkout-form"
                  disabled={submitting}
                  className="flex-1 cursor-pointer rounded-xl bg-indigo-cta px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-indigo-cta-hover disabled:opacity-60 shadow-sm min-h-[46px]"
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
