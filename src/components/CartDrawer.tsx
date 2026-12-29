import {
  AlertTriangle,
  ArrowLeft,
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
}

type DrawerStep = 'bag' | 'payment';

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
}: CartDrawerProps) {
  const [step, setStep] = useState<DrawerStep>('bag');
  const [currency, setCurrency] = useState<PaymentCurrency>('CDF');
  const [payerPhone, setPayerPhone] = useState('');
  const [payerName, setPayerName] = useState('');
  const [applyCredit, setApplyCredit] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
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
      await onCreateLockedOrder({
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
      setPayerName('');
      setStep('bag');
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-ink/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Panier et commande Mobile Money"
      onClick={onClose}
    >
      <aside
        className="animate-drawer-enter flex h-dvh w-full max-w-[480px] flex-col bg-paper sm:rounded-l-2xl overflow-hidden shadow-2xl border-l border-line"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-3 sm:px-5 py-2.5 sm:py-3.5 shrink-0 pt-[calc(0.625rem+env(safe-area-inset-top))]">
          <div className="flex items-center gap-2 min-w-0">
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
              <h2 className="font-editorial text-lg sm:text-xl font-bold text-navy truncate leading-tight">
                {step === 'bag' ? 'Mon panier' : 'Validation de commande'}
              </h2>
              <p className="text-[11px] text-ink-subtle tabular-nums truncate">
                {step === 'bag'
                  ? `${enrichedItems.length} livre(s) sélectionné(s)`
                  : 'Autorisation affichée juste après validation.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panier"
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-paper text-ink-muted hover:border-line-strong hover:text-navy transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-2.5 sm:py-4">
          {step === 'bag' && (
            <>
              {enrichedItems.length === 0 ? (
                <div className="rounded-2xl border border-line bg-surface px-5 py-10 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                  <p className="font-editorial text-xl font-bold text-navy">
                    Votre panier est vide
                  </p>
                  <p className="mt-1.5 text-xs sm:text-sm text-ink-muted">
                    Ajoutez « Comment prier » (1 000 FC) pour activer « Acheter ».
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {enrichedItems.map((entry) => {
                    const isRemoving = removingId === entry.bookId;
                    return (
                    <div
                      key={entry.bookId}
                      className={`flex gap-3 rounded-xl border border-line bg-surface p-2.5 sm:p-3 shadow-[0_2px_8px_rgba(11,30,120,0.04)] transition-all duration-200 ${
                        isRemoving ? 'opacity-0 translate-x-3 scale-[0.98]' : 'opacity-100'
                      }`}
                    >
                      <div className="w-13 sm:w-15 shrink-0">
                        <BookCover book={entry.book} size="thumb" />
                      </div>
                      <div className="flex flex-1 min-w-0 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="font-editorial text-[15px] font-bold leading-tight text-navy line-clamp-2 break-words">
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
                              className="cursor-pointer inline-flex h-8 w-8 -mr-1 -mt-1 items-center justify-center rounded-lg text-ink-subtle hover:bg-[#fee2e2] hover:text-[#b91c1c] active:scale-[0.92] transition-all duration-150 shrink-0"
                            >
                              <Trash2 className="h-4 w-4" strokeWidth={1.7} />
                            </button>
                          </div>
                          <p className="text-[11px] text-ink-muted truncate">
                            {entry.book.author} · PDF
                          </p>
                        </div>

                        <div className="mt-1.5 flex items-baseline justify-end gap-2 tabular-nums">
                          <span className="text-sm font-bold text-navy">
                            {formatMoney(entry.book.priceCdf, 'CDF')}
                          </span>
                          <span className="text-[11px] font-medium text-ink-subtle">
                            {formatMoney(
                              convertCdfToUsd(entry.book.priceCdf, config.usdToCdfRate),
                              'USD',
                            )}
                          </span>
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
            <form id="mm-checkout-form" onSubmit={handleSubmitOrder} className="space-y-2.5 sm:space-y-3.5">
              {/* Step 1: Compact 2-column Currency selector */}
              <div className="rounded-xl border border-line bg-surface p-2.5 sm:p-3.5 shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                <span className="block text-[11px] font-bold text-navy mb-2">
                  1. Devise de paiement
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('CDF');
                      setPayerName('');
                      setErrorMsg('');
                    }}
                    className={`cursor-pointer rounded-xl border-2 px-2.5 py-2 text-left transition-colors min-w-0 ${
                      currency === 'CDF'
                        ? 'border-success bg-success-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <FlagCdfIcon className="h-4 w-6 shrink-0 rounded-[2px] shadow-xs" />
                      <span className="text-xs font-extrabold text-navy tabular-nums truncate">
                        {formatMoney(subtotalCdf, 'CDF')}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] font-bold text-navy leading-tight">
                      Francs (CDF)
                    </div>
                    <div
                      className={`text-[10px] font-semibold leading-tight ${
                        currency === 'CDF' ? 'text-success' : 'text-ink-subtle'
                      }`}
                    >
                      Sans nom requis
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('USD');
                      setErrorMsg('');
                    }}
                    className={`cursor-pointer rounded-xl border-2 px-2.5 py-2 text-left transition-colors min-w-0 ${
                      currency === 'USD'
                        ? 'border-cobalt bg-cobalt-soft'
                        : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <FlagUsdIcon className="h-4 w-6 shrink-0 rounded-[2px] shadow-xs" />
                      <span className="text-xs font-extrabold text-navy tabular-nums truncate">
                        {formatMoney(subtotalUsd, 'USD')}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] font-bold text-navy leading-tight">
                      Dollars (USD)
                    </div>
                    <div
                      className={`text-[10px] font-semibold leading-tight ${
                        currency === 'USD' ? 'text-cobalt' : 'text-ink-subtle'
                      }`}
                    >
                      Nom obligatoire
                    </div>
                  </button>
                </div>
              </div>

              {/* Client Credit option if balance > 0 */}
              {availableCredit > 0 && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-cobalt-border bg-cobalt-soft/60 px-3 py-2 text-[11px] text-ink">
                  <input
                    type="checkbox"
                    checked={applyCredit}
                    onChange={(e) => setApplyCredit(e.target.checked)}
                    className="accent-cobalt shrink-0"
                  />
                  <span className="font-semibold text-navy leading-snug">
                    Déduire mon crédit ({formatMoney(availableCredit, currency)})
                  </span>
                </label>
              )}

              {/* Step 2: Distinct tinted payment form container */}
              {currency === 'CDF' ? (
                <div className="rounded-xl border border-success-border bg-success-soft/75 p-3 sm:p-4 space-y-2">
                  <div className="flex items-center gap-2">
                    <FlagCdfIcon className="h-4 w-6 rounded-[2px] shrink-0" />
                    <p className="text-xs sm:text-sm font-bold text-navy leading-tight">
                      Paiement CDF — numéro uniquement
                    </p>
                  </div>

                  <div>
                    <label htmlFor="mm-phone" className="block text-[11px] font-semibold text-navy mb-1">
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3 py-2 text-base sm:text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums min-h-[40px]"
                      />
                    </div>
                    {phoneValidation?.valid && (
                      <p className="mt-1 text-[10px] text-ink-muted leading-tight">
                        {phoneValidation.warning}
                      </p>
                    )}
                    {phoneValidation && !phoneValidation.valid && payerPhone.length > 0 && (
                      <p className="mt-1 text-[10px] font-semibold text-[#b91c1c]">
                        {phoneValidation.error}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-cobalt-border bg-cobalt-soft/80 p-3 sm:p-3.5 space-y-2">
                  <div className="flex items-start gap-2 rounded-lg border border-[#f2c97d] bg-pending-soft/85 px-2.5 py-1.5 text-[10px] sm:text-[11px] text-[#78350f] leading-tight">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-pending" aria-hidden="true" />
                    <p>
                      Saisissez le <strong>nom exact du titulaire</strong> Mobile Money (orthographe
                      et ordre identiques).
                    </p>
                  </div>

                  <div>
                    <label htmlFor="mm-phone" className="block text-[11px] font-semibold text-navy mb-1">
                      2. Numéro Mobile Money (10 chiffres)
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3 py-2 text-base sm:text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums min-h-[38px]"
                      />
                    </div>
                    {phoneValidation && !phoneValidation.valid && payerPhone.length > 0 && (
                      <p className="mt-1 text-[10px] font-semibold text-[#b91c1c]">
                        {phoneValidation.error}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="mm-payer-name"
                      className="block text-[11px] font-semibold text-navy mb-1"
                    >
                      3. Nom exact du titulaire (USD obligatoire)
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
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-3 py-2 text-base sm:text-sm uppercase text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none min-h-[38px]"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Compact single-block beneficiary reminder */}
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-surface px-3 py-2 text-[11px] text-ink-muted">
                <span>
                  Bénéficiaire : <strong className="text-navy">{config.beneficiaryName}</strong>
                </span>
                <span className="tabular-nums">
                  <strong className="text-navy">{config.beneficiaryPhone}</strong> ·{' '}
                  {config.paymentWindowMinutes} min
                </span>
              </div>

              {errorMsg && (
                <p
                  role="alert"
                  className="rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-[11px] font-semibold text-[#b91c1c] leading-snug"
                >
                  {errorMsg}
                </p>
              )}
            </form>
          )}
        </div>

        {/* Footer — ALWAYS pinned and reachable even with virtual keyboard */}
        <div className="border-t border-line bg-surface px-3 sm:px-5 py-2.5 sm:py-3.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] space-y-2 shadow-[0_-4px_14px_rgba(11,30,120,0.04)] shrink-0">
          <div className="flex justify-between items-baseline text-xs tabular-nums gap-2">
            <span className="text-ink-muted font-medium">
              {step === 'bag' ? 'Total estimé' : creditApplied > 0 ? 'Net à payer (crédit déduit)' : 'Net à payer'}
            </span>
            <div className="text-right">
              {step === 'bag' ? (
                <span className="inline-flex items-baseline gap-2">
                  <strong className="text-base font-extrabold text-navy">
                    {formatMoney(subtotalCdf, 'CDF')}
                  </strong>
                  <span className="text-[11px] text-ink-subtle">
                    ({formatMoney(subtotalUsd, 'USD')})
                  </span>
                </span>
              ) : (
                <strong className="text-base font-extrabold text-navy">
                  {formatMoney(amountDue, currency)}
                </strong>
              )}
            </div>
          </div>

          {step === 'bag' ? (
            <button
              type="button"
              disabled={enrichedItems.length === 0}
              onClick={handleProceedToPayment}
              className="w-full inline-flex items-center justify-center gap-2 cursor-pointer rounded-xl bg-indigo-cta px-4 py-2.5 sm:py-3 text-sm font-semibold text-white transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-line-strong disabled:text-ink-subtle shadow-sm min-h-[42px] sm:min-h-[46px]"
            >
              <CreditCard className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Acheter</span>
            </button>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setStep('bag');
                }}
                className="cursor-pointer rounded-xl border border-line bg-paper px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-navy hover:border-line-strong active:scale-[0.97] transition-all duration-150 min-h-[42px] shrink-0"
              >
                Retour
              </button>
              <button
                type="submit"
                form="mm-checkout-form"
                disabled={submitting}
                className="flex-1 cursor-pointer rounded-xl bg-indigo-cta px-3.5 sm:px-5 py-2.5 text-xs sm:text-sm font-semibold text-white transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.98] disabled:opacity-60 shadow-sm min-h-[42px] leading-tight text-center"
              >
                {submitting
                  ? 'Validation…'
                  : `Valider (${formatMoney(amountDue, currency)})`}
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
