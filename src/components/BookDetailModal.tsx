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
  const [activeTab, setActiveTab] = useState<'synopsis' | 'chapitres' | 'extrait' | 'details'>('synopsis');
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy/45 p-2 sm:p-5 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-detail-title"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter relative flex max-h-[calc(100dvh-16px)] sm:max-h-[90dvh] w-full max-w-[920px] flex-col overflow-hidden rounded-2xl bg-surface border border-line shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned compact header with cover, title, author, close */}
        <div className="flex items-start gap-3 sm:gap-5 border-b border-line bg-surface p-3 sm:p-5 shrink-0">
          <div className="w-[74px] sm:w-[110px] md:w-[130px] shrink-0">
            <BookCover book={book} size="detail" />
          </div>

          <div className="min-w-0 flex-1 pr-8 sm:pr-10">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] sm:text-xs font-medium text-ink-muted">
              <span className="text-cobalt font-semibold">{book.category}</span>
              <span aria-hidden="true">·</span>
              <span>{book.language}</span>
              <span aria-hidden="true">·</span>
              <span>{book.pages} p.</span>
            </div>

            <h2
              id="book-detail-title"
              className="mt-1 font-editorial text-lg sm:text-2xl lg:text-3xl font-extrabold leading-[1.1] text-navy break-words"
            >
              {book.title}
            </h2>

            <p className="mt-0.5 text-xs sm:text-sm font-semibold text-ink truncate">
              {book.author}
            </p>

            <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
              <span className="text-lg sm:text-2xl font-extrabold text-cobalt">
                {formatMoney(book.priceCdf, 'CDF')}
              </span>
              <span className="text-[11px] sm:text-xs font-medium text-ink-muted">
                ≈ {formatMoney(convertCdfToUsd(book.priceCdf, usdToCdfRate), 'USD')}
              </span>
            </div>

            <p className="mt-0.5 text-[10px] sm:text-xs font-semibold text-success">
              PDF intégral nominatif après confirmation
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fiche du livre"
            className="absolute top-2.5 right-2.5 sm:top-4 sm:right-4 z-20 inline-flex h-8 w-8 sm:h-10 sm:w-10 cursor-pointer items-center justify-center rounded-lg border border-line bg-paper text-navy hover:border-line-strong"
          >
            <X className="h-4 w-4 sm:h-5 sm:w-5" strokeWidth={1.9} />
          </button>
        </div>

        {/* Pinned primary actions row (always visible without scroll) */}
        <div className="flex items-center gap-2 border-b border-line bg-paper/70 px-3 sm:px-5 py-2 sm:py-3 shrink-0">
          <button
            type="button"
            onClick={handleAdd}
            className={`flex-1 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3.5 sm:px-5 py-2 sm:py-2.5 text-xs sm:text-sm font-semibold transition-all duration-150 active:scale-[0.97] min-h-[38px] sm:min-h-[44px] text-center leading-tight ${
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
            aria-label={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 sm:px-4 py-2 sm:py-2.5 text-xs sm:text-sm font-semibold transition-colors min-h-[38px] sm:min-h-[44px] whitespace-nowrap shrink-0 ${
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
            <span className="hidden min-[380px]:inline">
              {isFavorite ? 'Enregistré' : 'Favoris'}
            </span>
          </button>
        </div>

        {/* Fixed 4-tab bar fitting on 320px with zero horizontal scroll */}
        <div className="grid grid-cols-4 border-b border-line bg-surface px-1.5 sm:px-4 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('synopsis')}
            className={`cursor-pointer py-2 text-[11px] sm:text-sm font-semibold transition-colors border-b-2 -mb-px truncate ${
              activeTab === 'synopsis'
                ? 'border-indigo-cta text-navy'
                : 'border-transparent text-ink-muted hover:text-navy'
            }`}
          >
            Résumé
          </button>
          {book.chapters && book.chapters.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('chapitres')}
              className={`cursor-pointer py-2 text-[11px] sm:text-sm font-semibold transition-colors border-b-2 -mb-px truncate ${
                activeTab === 'chapitres'
                  ? 'border-indigo-cta text-navy'
                  : 'border-transparent text-ink-muted hover:text-navy'
              }`}
            >
              Sommaire
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('extrait')}
            className={`cursor-pointer py-2 text-[11px] sm:text-sm font-semibold transition-colors border-b-2 -mb-px truncate ${
              activeTab === 'extrait'
                ? 'border-indigo-cta text-navy'
                : 'border-transparent text-ink-muted hover:text-navy'
            }`}
          >
            Aperçu
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('details')}
            className={`cursor-pointer py-2 text-[11px] sm:text-sm font-semibold transition-colors border-b-2 -mb-px truncate ${
              activeTab === 'details'
                ? 'border-indigo-cta text-navy'
                : 'border-transparent text-ink-muted hover:text-navy'
            }`}
          >
            Détails
          </button>
        </div>

        {/* Bounded tab content (only scrolls internally if chapter list is long) */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 text-xs sm:text-sm leading-relaxed text-ink-muted">
          {activeTab === 'synopsis' && (
            <div className="space-y-3">
              <p className="break-words">{book.synopsis}</p>
              <div className="rounded-xl border border-line bg-paper px-3 py-2.5 space-y-1">
                <p className="text-[11px] font-bold text-navy">Note de la librairie</p>
                <p className="text-xs leading-snug text-ink-muted">{book.librarianNote}</p>
              </div>
            </div>
          )}

          {activeTab === 'chapitres' && book.chapters && (
            <ol className="divide-y divide-line rounded-xl border border-line bg-paper text-xs sm:text-sm">
              {book.chapters.map((ch) => (
                <li
                  key={ch.number}
                  className="flex items-start justify-between gap-2 px-3 py-2"
                >
                  <span className="text-ink min-w-0 break-words leading-snug">
                    <span className="font-semibold text-navy tabular-nums mr-1">
                      {ch.number}.
                    </span>
                    {ch.title}
                  </span>
                  <span className="text-[11px] text-ink-subtle tabular-nums shrink-0 pt-0.5">
                    p. {ch.page}
                  </span>
                </li>
              ))}
            </ol>
          )}

          {activeTab === 'extrait' && (
            <blockquote className="font-tagline italic text-base sm:text-lg leading-[1.55] text-ink">
              {book.excerpt}
            </blockquote>
          )}

          {activeTab === 'details' && (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-2.5 rounded-xl border border-line bg-paper p-3 text-xs">
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Format</dt>
                  <dd className="font-semibold text-ink break-words">
                    {book.hasAttachedPdf ? 'PDF intégral sécurisé' : 'PDF numérique'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Parution</dt>
                  <dd className="font-semibold text-ink tabular-nums">{book.year}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Éditeur</dt>
                  <dd className="font-semibold text-ink break-words">{book.publisher}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-subtle">Pagination</dt>
                  <dd className="font-semibold text-ink tabular-nums">{book.pages} pages</dd>
                </div>
                {book.originalTitle && (
                  <div className="min-w-0">
                    <dt className="text-ink-subtle">Titre original</dt>
                    <dd className="font-semibold text-ink italic break-words">{book.originalTitle}</dd>
                  </div>
                )}
                {book.translator && (
                  <div className="min-w-0">
                    <dt className="text-ink-subtle">Traduction</dt>
                    <dd className="font-semibold text-ink break-words">{book.translator}</dd>
                  </div>
                )}
                <div className="col-span-2 min-w-0">
                  <dt className="text-ink-subtle">ISBN-13</dt>
                  <dd className="font-semibold text-ink tabular-nums break-all">{book.isbn}</dd>
                </div>
                {book.editionNote && (
                  <div className="col-span-2 min-w-0">
                    <dt className="text-ink-subtle">Édition</dt>
                    <dd className="font-medium text-ink break-words">{book.editionNote}</dd>
                  </div>
                )}
              </dl>
              {book.rightsNote && (
                <p className="text-[11px] leading-snug text-ink-subtle px-1">
                  {book.rightsNote}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

