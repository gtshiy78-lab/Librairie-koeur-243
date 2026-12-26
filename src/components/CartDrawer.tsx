import { AlertTriangle, CheckCircle2, Clock, Minus, Plus, Trash2, X } from 'lucide-react';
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
  validateDrcPhone,
} from '../utils/crypto';
import { BookCover } from './BookCover';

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
  const [currency, setCurrency] = useState<PaymentCurrency>('USD');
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
      const created = await onCreateLockedOrder({
        currency,
        payerPhone: cleanedPhone,
        ...(currency === 'USD' ? { payerName: payerName.trim() } : {}),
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
        className="animate-drawer-enter flex h-full w-full max-w-[490px] flex-col bg-surface border-l border-line"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <div>
            <h2 className="font-editorial text-2xl font-semibold text-ink">
              {step === 'bag'
                ? 'Consulter mon panier'
                : step === 'payment'
                  ? 'Validation Mobile Money'
                  : 'Instructions de paiement'}
            </h2>
            <p className="text-xs text-ink-subtle tabular-nums">
              {step === 'bag' && `${enrichedItems.reduce((s, i) => s + i.quantity, 0)} livre(s) sélectionné(s)`}
              {step === 'payment' && 'La commande sera verrouillée après validation.'}
              {step === 'instructions' && lockedOrder && `Commande ${lockedOrder.id}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panier"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-sm border border-line text-ink hover:border-line-strong"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-6">
          {step === 'bag' && (
            <>
              {enrichedItems.length === 0 ? (
                <div className="py-16 text-center">
                  <p className="font-editorial text-2xl font-semibold text-ink">
                    Votre panier est vide
                  </p>
                  <p className="mt-2 text-sm text-ink-muted">
                    Sélectionnez un ou plusieurs livres PDF pour activer le bouton « Acheter ».
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {enrichedItems.map((entry) => (
                    <div
                      key={`${entry.bookId}-${entry.edition}`}
                      className="flex gap-4 py-4 first:pt-0"
                    >
                      <div className="w-16 shrink-0">
                        <BookCover book={entry.book} size="thumb" />
                      </div>
                      <div className="flex flex-1 min-w-0 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="font-editorial text-lg font-semibold leading-tight text-ink truncate">
                              {entry.book.title}
                            </h3>
                            <button
                              type="button"
                              aria-label={`Retirer ${entry.book.title}`}
                              onClick={() => onRemoveItem(entry.bookId, entry.edition)}
                              className="cursor-pointer p-1 text-ink-subtle hover:text-ink"
                            >
                              <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                            </button>
                          </div>
                          <p className="text-xs text-ink-muted mt-0.5">
                            {entry.book.author} · PDF numérique
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-3">
                          <div className="inline-flex items-center border border-line rounded-sm">
                            <button
                              type="button"
                              aria-label="Diminuer la quantité"
                              onClick={() => onUpdateQuantity(entry.bookId, entry.edition, -1)}
                              className="cursor-pointer h-8 w-8 inline-flex items-center justify-center text-ink hover:bg-paper"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="px-2.5 text-xs font-medium tabular-nums">
                              {entry.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label="Augmenter la quantité"
                              onClick={() => onUpdateQuantity(entry.bookId, entry.edition, 1)}
                              className="cursor-pointer h-8 w-8 inline-flex items-center justify-center text-ink hover:bg-paper"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="text-right tabular-nums">
                            <div className="text-sm font-medium text-ink">
                              {formatMoney(entry.unitPriceUsd * entry.quantity, 'USD')}
                            </div>
                            <div className="text-[11px] text-ink-subtle">
                              {formatMoney(
                                convertUsdToCdf(entry.unitPriceUsd * entry.quantity, config.usdToCdfRate),
                                'CDF',
                              )}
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
            <form id="mm-checkout-form" onSubmit={handleSubmitOrder} className="space-y-5">
              {/* Step 1: Currency selector (distinct forms!) */}
              <div>
                <span className="block text-xs font-medium text-ink mb-2">
                  1. Choisissez votre devise de paiement
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('USD');
                      setErrorMsg('');
                    }}
                    className={`cursor-pointer rounded-sm border px-3 py-3 text-left transition-colors ${
                      currency === 'USD'
                        ? 'border-cobalt bg-cobalt-soft text-cobalt'
                        : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    <div className="text-xs font-semibold">Dollars américains (USD)</div>
                    <div className="mt-0.5 text-xs tabular-nums">
                      {formatMoney(subtotalUsd, 'USD')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCurrency('CDF');
                      setPayerName('');
                      setErrorMsg('');
                    }}
                    className={`cursor-pointer rounded-sm border px-3 py-3 text-left transition-colors ${
                      currency === 'CDF'
                        ? 'border-cobalt bg-cobalt-soft text-cobalt'
                        : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    <div className="text-xs font-semibold">Francs congolais (CDF)</div>
                    <div className="mt-0.5 text-xs tabular-nums">
                      {formatMoney(convertUsdToCdf(subtotalUsd, config.usdToCdfRate), 'CDF')}
                    </div>
                  </button>
                </div>
              </div>

              {/* Client Credit option if balance > 0 */}
              {availableCredit > 0 && (
                <label className="flex cursor-pointer items-start gap-3 border border-line bg-paper p-3.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={applyCredit}
                    onChange={(e) => setApplyCredit(e.target.checked)}
                    className="mt-0.5 accent-cobalt"
                  />
                  <div>
                    <span className="font-medium">
                      Utiliser mon crédit disponible ({formatMoney(availableCredit, currency)})
                    </span>
                    <p className="mt-0.5 text-ink-muted">
                      Déduit automatiquement du total ; vous complétez la différence par Mobile
                      Money si nécessaire.
                    </p>
                  </div>
                </label>
              )}

              {/* Common field: 10-digit Mobile Money phone */}
              <div>
                <label htmlFor="mm-phone" className="block text-xs font-medium text-ink mb-1">
                  2. Numéro Mobile Money (10 chiffres, commence par 0)
                </label>
                <input
                  id="mm-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={payerPhone}
                  onChange={(e) => setPayerPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="Ex. 0991234567"
                  className="w-full rounded-sm border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none tabular-nums"
                />
                {phoneValidation?.valid && (
                  <p className="mt-1.5 text-[11px] text-ink-muted leading-relaxed">
                    {phoneValidation.warning}
                  </p>
                )}
                {phoneValidation && !phoneValidation.valid && payerPhone.length > 0 && (
                  <p className="mt-1.5 text-[11px] font-medium text-[#8B2626]">
                    {phoneValidation.error}
                  </p>
                )}
              </div>

              {/* DISTINCT USD-ONLY FIELD: Exact Payer Name */}
              {currency === 'USD' && (
                <div className="space-y-2.5">
                  <div className="border border-[#C9B38C] bg-[#FAF6EE] p-3.5 text-xs text-[#4F3B18] leading-relaxed flex gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <p>
                      Veuillez saisir le nom exact du titulaire du compte Mobile Money. Respectez
                      l&apos;orthographe, l&apos;ordre des noms et les espaces. Toute différence
                      peut empêcher la reconnaissance automatique de votre paiement.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="mm-payer-name"
                      className="block text-xs font-medium text-ink mb-1"
                    >
                      3. Nom exact du titulaire du compte Mobile Money
                    </label>
                    <input
                      id="mm-payer-name"
                      type="text"
                      value={payerName}
                      onChange={(e) => setPayerName(e.target.value)}
                      placeholder="Tel qu’affiché dans le SMS de confirmation USD"
                      className="w-full rounded-sm border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* Beneficiary reminder */}
              <div className="border-t border-line pt-4 text-xs text-ink-muted space-y-1">
                <p>
                  Bénéficiaire prévu :{' '}
                  <strong className="text-ink">{config.beneficiaryName}</strong>
                </p>
                <p>
                  Numéro de réception :{' '}
                  <strong className="text-ink tabular-nums">{config.beneficiaryPhone}</strong>
                </p>
                <p>
                  Délai de paiement après validation :{' '}
                  <strong className="text-ink">{config.paymentWindowMinutes} minutes</strong>
                </p>
              </div>

              {errorMsg && (
                <p role="alert" className="text-xs font-medium text-[#8B2626] leading-relaxed">
                  {errorMsg}
                </p>
              )}
            </form>
          )}

          {step === 'instructions' && lockedOrder && (
            <div className="space-y-5">
              {isExpired ? (
                <div className="border border-[#D8B4B4] bg-[#FAF1F1] p-4 text-sm text-[#7A2323]">
                  <p className="font-semibold">Session de paiement expirée</p>
                  <p className="mt-1 text-xs leading-relaxed">
                    Le délai de {config.paymentWindowMinutes} minutes est écoulé sans confirmation.
                    Veuillez recommencer une nouvelle commande pour générer une session active.
                  </p>
                </div>
              ) : (
                <div className="border border-line bg-paper p-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <Clock className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-medium text-ink">Délai restant pour payer</p>
                      <p className="text-[11px] text-ink-muted">
                        Commande verrouillée · montant non modifiable
                      </p>
                    </div>
                  </div>
                  <span className="font-editorial text-3xl font-semibold text-cobalt tabular-nums">
                    {formatRemainingTime(remainingMs)}
                  </span>
                </div>
              )}

              <div className="border border-line bg-surface p-5 space-y-2.5 text-sm">
                <div className="flex items-center gap-2 text-cobalt text-xs font-medium">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Commande enregistrée et instructions transmises par SMS</span>
                </div>
                <div className="flex justify-between text-xs text-ink-muted pt-2 border-t border-line">
                  <span>Montant exact à envoyer</span>
                  <span className="font-semibold text-ink text-base tabular-nums">
                    {formatMoney(lockedOrder.amountDue, lockedOrder.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-ink-muted">
                  <span>Bénéficiaire</span>
                  <span className="font-medium text-ink">{lockedOrder.beneficiaryName}</span>
                </div>
                <div className="flex justify-between text-xs text-ink-muted">
                  <span>Numéro Mobile Money</span>
                  <span className="font-semibold text-ink tabular-nums">
                    {lockedOrder.beneficiaryPhone}
                  </span>
                </div>
                {lockedOrder.payerName && (
                  <div className="flex justify-between text-xs text-ink-muted">
                    <span>Titulaire déclaré (USD)</span>
                    <span className="font-medium text-ink">{lockedOrder.payerName}</span>
                  </div>
                )}
                <div className="flex justify-between text-xs text-ink-muted">
                  <span>Votre numéro</span>
                  <span className="font-medium text-ink tabular-nums">{lockedOrder.payerPhone}</span>
                </div>
              </div>

              {/* USSD Guide */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-ink">
                  Étapes USSD (codes à vérifier auprès des opérateurs avant production)
                </h3>
                {config.ussdGuides.map((guide) => (
                  <div key={guide.operator} className="border border-line bg-paper p-3.5">
                    <p className="text-xs font-semibold text-ink">{guide.operator}</p>
                    <ol className="mt-1.5 space-y-1 text-[11px] text-ink-muted list-decimal list-inside leading-relaxed">
                      {guide.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>

              <p className="text-xs text-ink-muted leading-relaxed">
                Dès confirmation effective de votre paiement, un{' '}
                <strong className="text-ink">code de validation à 6 chiffres</strong> vous sera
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
                className="w-full cursor-pointer rounded-sm bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-cobalt transition-colors min-h-[44px]"
              >
                Suivre ma commande
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        {step !== 'instructions' && (
          <div className="border-t border-line bg-paper px-6 py-5 space-y-4">
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between text-ink-muted text-xs tabular-nums">
                <span>Sous-total</span>
                <span>
                  {step === 'bag'
                    ? `${formatMoney(subtotalUsd, 'USD')} · ${formatMoney(convertUsdToCdf(subtotalUsd, config.usdToCdfRate), 'CDF')}`
                    : formatMoney(subtotal, currency)}
                </span>
              </div>
              {step === 'payment' && creditApplied > 0 && (
                <div className="flex justify-between text-cobalt text-xs tabular-nums">
                  <span>Crédit appliqué</span>
                  <span>- {formatMoney(creditApplied, currency)}</span>
                </div>
              )}
              {step === 'payment' && (
                <div className="flex justify-between border-t border-line pt-2 font-semibold text-ink tabular-nums">
                  <span>Net à payer</span>
                  <span>{formatMoney(amountDue, currency)}</span>
                </div>
              )}
            </div>

            {step === 'bag' ? (
              <button
                type="button"
                disabled={enrichedItems.length === 0}
                onClick={handleProceedToPayment}
                className="w-full cursor-pointer rounded-sm bg-cobalt px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-cobalt-hover disabled:cursor-not-allowed disabled:bg-line-strong disabled:text-ink-subtle min-h-[44px]"
              >
                Acheter
              </button>
            ) : (
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg('');
                    setStep('bag');
                  }}
                  className="cursor-pointer rounded-sm border border-line bg-surface px-4 py-3 text-sm font-medium text-ink hover:border-line-strong min-h-[44px]"
                >
                  Retour
                </button>
                <button
                  type="submit"
                  form="mm-checkout-form"
                  disabled={submitting}
                  className="flex-1 cursor-pointer rounded-sm bg-cobalt px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-cobalt-hover disabled:opacity-60 min-h-[44px]"
                >
                  {submitting
                    ? 'Validation…'
                    : `Valider (${formatMoney(amountDue, currency)})`}
                </button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
