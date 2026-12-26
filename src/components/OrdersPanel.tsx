import { CheckCircle2, Clock, Download, KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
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
  onNotify: (msg: string) => void;
}

const STATUS_LABELS: Record<OrderRecord['status'], string> = {
  pending_payment: 'En attente de paiement',
  needs_review: 'Vérification manuelle en cours',
  confirmed: 'Paiement confirmé',
  expired: 'Session expirée',
};

export function OrdersPanel({
  orders,
  books,
  profile,
  onValidateCode,
  onChooseSurplus,
  onExpireOrder,
  onNotify,
}: OrdersPanelProps) {
  const [codeInputs, setCodeInputs] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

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
    const book = books.find((b) => b.id === bookId);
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
          title: snapshot.title,
          author: snapshot.author,
          publisher: snapshot.publisher,
          year: snapshot.year,
          synopsis: book?.synopsis || '',
          excerpt: book?.excerpt || '',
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

  return (
    <section className="mx-auto max-w-[1100px] px-5 sm:px-8 py-12 sm:py-16">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <h1 className="font-editorial text-4xl font-semibold text-ink">
            Mes commandes & bibliothèque PDF
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Suivez vos paiements Mobile Money, saisissez votre code à 6 chiffres et téléchargez vos
            ouvrages nominatifs.
          </p>
        </div>

        <div className="flex gap-6 text-right tabular-nums">
          <div>
            <p className="text-xs text-ink-subtle">Crédit USD</p>
            <p className="text-lg font-semibold text-ink">
              {formatMoney(profile?.creditUsd || 0, 'USD')}
            </p>
          </div>
          <div>
            <p className="text-xs text-ink-subtle">Crédit CDF</p>
            <p className="text-lg font-semibold text-ink">
              {formatMoney(profile?.creditCdf || 0, 'CDF')}
            </p>
          </div>
        </div>
      </div>

      {orders.length === 0 ? (
        <div className="py-20 text-center border-b border-line">
          <p className="font-editorial text-2xl font-semibold text-ink">
            Aucune commande pour le moment
          </p>
          <p className="mt-2 text-sm text-ink-muted">
            Vos achats numériques apparaîtront ici dès la validation de votre panier.
          </p>
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          {orders.map((order) => {
            const remainingMs = order.expiresAtMs - nowMs;
            const visuallyExpired =
              order.status === 'pending_payment' && remainingMs <= 0;

            return (
              <article
                key={order.id}
                className="border border-line bg-surface p-6 space-y-5"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-subtle tabular-nums">
                      <span className="font-semibold text-ink">{order.id}</span>
                      <span aria-hidden="true">·</span>
                      <span>{order.currency}</span>
                      <span aria-hidden="true">·</span>
                      <span>{order.payerPhone}</span>
                      {order.payerName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{order.payerName}</span>
                        </>
                      )}
                    </div>
                    <p
                      className={`mt-1.5 text-sm font-medium ${
                        order.status === 'confirmed'
                          ? 'text-cobalt'
                          : visuallyExpired || order.status === 'expired'
                            ? 'text-[#8B2626]'
                            : 'text-ink'
                      }`}
                    >
                      {visuallyExpired ? 'Session expirée' : STATUS_LABELS[order.status]}
                    </p>
                  </div>

                  <div className="text-left sm:text-right tabular-nums">
                    <p className="text-lg font-semibold text-ink">
                      {formatMoney(order.amountDue, order.currency)}
                    </p>
                    {order.creditApplied > 0 && (
                      <p className="text-xs text-ink-subtle">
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
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                    >
                      <div>
                        <span className="font-medium text-ink">{item.title}</span>
                        <span className="text-ink-muted">
                          {' '}
                          · {item.author} × {item.quantity}
                        </span>
                      </div>

                      {order.status === 'confirmed' && order.codeValidated ? (
                        <button
                          type="button"
                          disabled={busyId === `${order.id}-${item.bookId}`}
                          onClick={() => handleDownloadPdf(order, item.bookId)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm bg-cobalt px-3.5 py-2 text-xs font-medium text-white hover:bg-cobalt-hover transition-colors whitespace-nowrap self-start sm:self-auto"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {busyId === `${order.id}-${item.bookId}`
                              ? 'Préparation…'
                              : 'Télécharger PDF'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-xs text-ink-subtle tabular-nums">
                          {formatMoney(item.unitPrice * item.quantity, order.currency)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>

                {/* Pending countdown */}
                {order.status === 'pending_payment' && !visuallyExpired && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-xs text-ink-muted">
                    <div className="flex items-center gap-2">
                      <Clock className="h-4 w-4 text-cobalt" aria-hidden="true" />
                      <span>
                        Envoyez <strong className="text-ink tabular-nums">{formatMoney(order.amountDue, order.currency)}</strong> au{' '}
                        <strong className="text-ink tabular-nums">{order.beneficiaryPhone}</strong> ({order.beneficiaryName}).
                      </span>
                    </div>
                    <span className="font-semibold text-cobalt tabular-nums">
                      Temps restant : {formatRemainingTime(remainingMs)}
                    </span>
                  </div>
                )}

                {visuallyExpired && order.status === 'pending_payment' && (
                  <div className="border-t border-line pt-4 flex items-center justify-between gap-3 text-xs">
                    <span className="text-[#8B2626]">
                      Délai de 20 minutes écoulé sans confirmation.
                    </span>
                    <button
                      type="button"
                      onClick={() => onExpireOrder(order.id)}
                      className="cursor-pointer font-medium text-ink underline"
                    >
                      Marquer comme expirée
                    </button>
                  </div>
                )}

                {/* 6-digit single-use validation code entry */}
                {order.status === 'confirmed' && !order.codeValidated && (
                  <div className="border-t border-line pt-4 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-medium text-ink">
                      <KeyRound className="h-4 w-4 text-cobalt" aria-hidden="true" />
                      <span>
                        Saisissez le code de validation à 6 chiffres reçu par SMS pour débloquer
                        vos PDF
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
                        className="flex-1 rounded-sm border border-line bg-paper px-3.5 py-2 text-sm tracking-[0.2em] text-ink focus:border-cobalt focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => handleSubmitCode(order)}
                        className="cursor-pointer rounded-sm bg-ink px-5 py-2 text-sm font-medium text-white hover:bg-cobalt transition-colors whitespace-nowrap"
                      >
                        {busyId === order.id ? 'Vérification…' : 'Valider le code'}
                      </button>
                    </div>
                    {errors[order.id] && (
                      <p className="text-xs font-medium text-[#8B2626]">{errors[order.id]}</p>
                    )}
                  </div>
                )}

                {order.status === 'confirmed' && order.codeValidated && (
                  <div className="border-t border-line pt-3 flex items-center gap-2 text-xs text-cobalt">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>
                      Code unique validé — chaque PDF généré est nominatif et protégé.
                    </span>
                  </div>
                )}

                {/* Surplus choice */}
                {order.status === 'confirmed' && order.surplusAmount > 0 && (
                  <div className="border border-line bg-paper p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-semibold text-ink">
                        Surplus détecté : {formatMoney(order.surplusAmount, order.currency)}
                      </span>
                      {order.surplusChoice !== 'none' && (
                        <span className="text-cobalt font-medium">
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
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'credit')}
                            className="cursor-pointer rounded-sm bg-cobalt px-3.5 py-2 font-medium text-white hover:bg-cobalt-hover"
                          >
                            Option A : Garder en crédit client
                          </button>
                          <button
                            type="button"
                            onClick={() => onChooseSurplus(order, 'refund')}
                            className="cursor-pointer rounded-sm border border-line bg-surface px-3.5 py-2 font-medium text-ink hover:border-ink"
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
                          <strong className="text-ink">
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
