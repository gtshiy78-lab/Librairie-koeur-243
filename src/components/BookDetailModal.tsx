import { Check, Heart, ShoppingBag, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Book } from '../types';
import { convertCdfToUsd, formatMoney } from '../utils/crypto';
import { BookCover } from './BookCover';

interface BookDetailModalProps {
  book: Book | null;
  usdToCdfRate: number;
  isFavorite: boolean;
  isInCart: boolean;
  onClose: () => void;
  onToggleFavorite: (bookId: string) => void;
  onAddToCart: (book: Book) => boolean;
}

export function BookDetailModal({
  book,
  usdToCdfRate,
  isFavorite,
  isInCart,
  onClose,
  onToggleFavorite,
  onAddToCart,
}: BookDetailModalProps) {
  const [activeTab, setActiveTab] = useState<'synopsis' | 'chapitres' | 'extrait'>('synopsis');
  const [justAdded, setJustAdded] = useState(false);
  const addLockRef = useRef(false);

  useEffect(() => {
    setActiveTab('synopsis');
    setJustAdded(false);
    addLockRef.current = false;
  }, [book?.id]);

  useEffect(() => {
    if (!book) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [book, onClose]);

  if (!book) return null;

  const handleAdd = () => {
    if (addLockRef.current) return;
    addLockRef.current = true;
    const added = onAddToCart(book);
    if (added) {
      setJustAdded(true);
      window.setTimeout(() => setJustAdded(false), 1600);
    }
    window.setTimeout(() => {
      addLockRef.current = false;
    }, 350);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy/45 p-2.5 sm:p-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-detail-title"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter relative max-h-[92vh] max-h-[92dvh] w-full max-w-[960px] overflow-y-auto rounded-2xl bg-surface border border-line shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer la fiche du livre"
          className="sticky float-right top-3 right-3 sm:top-4 sm:right-4 z-20 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface/95 text-navy hover:border-line-strong"
        >
          <X className="h-5 w-5" strokeWidth={1.85} />
        </button>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 sm:gap-8 p-4 sm:p-8 lg:p-10 clear-both md:clear-none">
          <div className="md:col-span-5 flex flex-col gap-4 sm:gap-5 min-w-0">
            <div className="w-full max-w-[230px] sm:max-w-[270px] md:max-w-none mx-auto md:mx-0">
              <BookCover book={book} size="detail" />
            </div>

            <dl className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-line bg-paper p-3.5 sm:p-4 text-xs">
              <div className="min-w-0">
                <dt className="text-ink-subtle">Format</dt>
                <dd className="font-semibold text-ink mt-0.5 break-words">
                  {book.hasAttachedPdf ? 'PDF intégral sécurisé' : 'PDF numérique sécurisé'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">Parution</dt>
                <dd className="font-semibold text-ink mt-0.5 tabular-nums">{book.year}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">Éditeur</dt>
                <dd className="font-semibold text-ink mt-0.5 break-words">{book.publisher}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">Pagination</dt>
                <dd className="font-semibold text-ink mt-0.5 tabular-nums">{book.pages} pages</dd>
              </div>
              {book.originalTitle && (
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Titre original</dt>
                  <dd className="font-semibold text-ink mt-0.5 italic break-words">{book.originalTitle}</dd>
                </div>
              )}
              {book.translator && (
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Traduction</dt>
                  <dd className="font-semibold text-ink mt-0.5 break-words">{book.translator}</dd>
                </div>
              )}
              <div className="min-[360px]:col-span-2 min-w-0">
                <dt className="text-ink-subtle">ISBN-13</dt>
                <dd className="font-semibold text-ink mt-0.5 tabular-nums break-all">{book.isbn}</dd>
              </div>
              {book.editionNote && (
                <div className="min-[360px]:col-span-2 min-w-0">
                  <dt className="text-ink-subtle">Édition</dt>
                  <dd className="font-medium text-ink mt-0.5 break-words">{book.editionNote}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="md:col-span-7 flex flex-col min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-ink-muted">
              <span className="text-cobalt">{book.category}</span>
              <span aria-hidden="true">·</span>
              <span>{book.language}</span>
              <span aria-hidden="true">·</span>
              <span>PDF nominatif</span>
              {book.editorialTag && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-indigo-cta font-semibold">{book.editorialTag}</span>
                </>
              )}
            </div>

            <h2
              id="book-detail-title"
              className="mt-2 font-editorial text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-[1.08] text-navy balance-text break-words"
            >
              {book.title}
            </h2>

            {book.subtitle && (
              <p className="mt-1.5 font-tagline italic text-base sm:text-lg text-ink-muted">{book.subtitle}</p>
            )}

            <p className="mt-2 text-sm sm:text-base font-semibold text-ink">{book.author}</p>

            <div className="mt-5 sm:mt-6 flex flex-wrap items-center justify-between gap-3 sm:gap-4 rounded-xl border border-cobalt-border bg-cobalt-soft px-4 py-3.5 sm:px-5 sm:py-4 tabular-nums">
              <div>
                <div className="text-xl sm:text-2xl font-extrabold text-navy">
                  {formatMoney(book.priceCdf, 'CDF')}
                </div>
                <div className="text-xs font-medium text-ink-muted mt-0.5">
                  ou {formatMoney(convertCdfToUsd(book.priceCdf, usdToCdfRate), 'USD')}
                  {book.isTestPrice ? ' · Prix de test provisoire' : ''}
                </div>
              </div>
              <div className="text-xs font-semibold text-success">
                Disponible après confirmation
              </div>
            </div>

            <div className="mt-4 sm:mt-5 flex flex-col sm:flex-row gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={handleAdd}
                className={`flex-1 inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-5 sm:px-6 py-3 text-sm font-semibold transition-all duration-150 active:scale-[0.97] min-h-[46px] text-center leading-tight ${
                  justAdded
                    ? 'bg-success text-white animate-btn-pop'
                    : isInCart
                      ? 'border border-success-border bg-success-soft text-success hover:bg-success-soft/80'
                      : 'bg-indigo-cta text-white hover:bg-indigo-cta-hover'
                }`}
              >
                {justAdded ? (
                  <>
                    <Check className="h-4 w-4 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                    <span>Ajouté</span>
                  </>
                ) : isInCart ? (
                  <>
                    <Check className="h-4 w-4 shrink-0" strokeWidth={2.2} aria-hidden="true" />
                    <span>Déjà dans le panier</span>
                  </>
                ) : (
                  <>
                    <ShoppingBag className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                    <span>Ajouter au panier</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite(book.id)}
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-5 py-3 text-sm font-semibold transition-colors min-h-[46px] whitespace-nowrap ${
                  isFavorite
                    ? 'border-cobalt bg-cobalt-soft text-cobalt'
                    : 'border-line bg-surface text-navy hover:border-line-strong'
                }`}
              >
                <Heart
                  className="h-4 w-4 shrink-0"
                  strokeWidth={1.85}
                  fill={isFavorite ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
                <span>{isFavorite ? 'Enregistré' : 'Favoris'}</span>
              </button>
            </div>

            <div className="mt-6 sm:mt-7 border-b border-line flex items-center gap-4 sm:gap-5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveTab('synopsis')}
                className={`cursor-pointer pb-2.5 text-sm font-semibold transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 min-h-[42px] ${
                  activeTab === 'synopsis'
                    ? 'border-indigo-cta text-navy'
                    : 'border-transparent text-ink-muted hover:text-navy'
                }`}
              >
                Présentation
              </button>
              {book.chapters && book.chapters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('chapitres')}
                  className={`cursor-pointer pb-2.5 text-sm font-semibold transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 min-h-[42px] ${
                    activeTab === 'chapitres'
                      ? 'border-indigo-cta text-navy'
                      : 'border-transparent text-ink-muted hover:text-navy'
                  }`}
                >
                  Sommaire ({book.chapters.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('extrait')}
                className={`cursor-pointer pb-2.5 text-sm font-semibold transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 min-h-[42px] ${
                  activeTab === 'extrait'
                    ? 'border-indigo-cta text-navy'
                    : 'border-transparent text-ink-muted hover:text-navy'
                }`}
              >
                Aperçu
              </button>
            </div>

            <div className="mt-4 text-sm sm:text-[15px] leading-[1.68] text-ink-muted">
              {activeTab === 'synopsis' && <p className="break-words">{book.synopsis}</p>}
              {activeTab === 'chapitres' && book.chapters && (
                <ol className="divide-y divide-line rounded-xl border border-line bg-paper text-xs sm:text-sm">
                  {book.chapters.map((ch) => (
                    <li
                      key={ch.number}
                      className="flex items-start justify-between gap-3 px-3.5 sm:px-4 py-2.5"
                    >
                      <span className="text-ink min-w-0 break-words">
                        <span className="font-semibold text-navy tabular-nums mr-1.5">
                          {ch.number}.
                        </span>
                        {ch.title}
                      </span>
                      <span className="text-xs text-ink-subtle tabular-nums shrink-0 pt-0.5">
                        p. {ch.page}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {activeTab === 'extrait' && (
                <blockquote className="font-tagline italic text-lg leading-[1.6] text-ink">
                  {book.excerpt}
                </blockquote>
              )}
            </div>

            <div className="mt-6 rounded-xl border border-line bg-paper px-5 py-4 space-y-1.5">
              <p className="text-xs font-semibold text-navy">Note de la librairie</p>
              <p className="text-sm leading-relaxed text-ink-muted">{book.librarianNote}</p>
              {book.rightsNote && (
                <p className="pt-2 border-t border-line text-[11px] leading-relaxed text-ink-subtle">
                  {book.rightsNote}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

