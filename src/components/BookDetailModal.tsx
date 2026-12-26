import { Check, Heart, ShoppingBag, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Book } from '../types';
import { convertUsdToCdf, formatMoney } from '../utils/crypto';
import { BookCover } from './BookCover';

interface BookDetailModalProps {
  book: Book | null;
  usdToCdfRate: number;
  isFavorite: boolean;
  onClose: () => void;
  onToggleFavorite: (bookId: string) => void;
  onAddToCart: (book: Book) => void;
}

export function BookDetailModal({
  book,
  usdToCdfRate,
  isFavorite,
  onClose,
  onToggleFavorite,
  onAddToCart,
}: BookDetailModalProps) {
  const [activeTab, setActiveTab] = useState<'synopsis' | 'extrait'>('synopsis');
  const [justAdded, setJustAdded] = useState(false);

  useEffect(() => {
    setActiveTab('synopsis');
    setJustAdded(false);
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
    onAddToCart(book);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 sm:p-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-detail-title"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter relative max-h-[90vh] w-full max-w-[940px] overflow-y-auto bg-surface border border-line"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer la fiche du livre"
          className="sticky float-right top-4 right-4 z-20 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-sm border border-line bg-surface/95 text-ink hover:border-line-strong"
        >
          <X className="h-5 w-5" strokeWidth={1.75} />
        </button>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 p-6 sm:p-10 clear-both md:clear-none">
          <div className="md:col-span-5 flex flex-col gap-5">
            <BookCover book={book} size="detail" />

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-line pt-4 text-xs">
              <div>
                <dt className="text-ink-subtle">Format</dt>
                <dd className="font-medium text-ink mt-0.5">PDF numérique sécurisé</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">Parution</dt>
                <dd className="font-medium text-ink mt-0.5 tabular-nums">{book.year}</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">Éditeur</dt>
                <dd className="font-medium text-ink mt-0.5">{book.publisher}</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">Pagination</dt>
                <dd className="font-medium text-ink mt-0.5 tabular-nums">{book.pages} pages</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-ink-subtle">ISBN-13</dt>
                <dd className="font-medium text-ink mt-0.5 tabular-nums">{book.isbn}</dd>
              </div>
            </dl>
          </div>

          <div className="md:col-span-7 flex flex-col">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span>{book.category}</span>
              <span aria-hidden="true">·</span>
              <span>{book.language}</span>
              <span aria-hidden="true">·</span>
              <span>PDF nominatif</span>
            </div>

            <h2
              id="book-detail-title"
              className="mt-2 font-editorial text-3xl sm:text-4xl font-semibold leading-[1.08] text-ink balance-text"
            >
              {book.title}
            </h2>

            {book.subtitle && (
              <p className="mt-1 font-editorial italic text-lg text-ink-muted">{book.subtitle}</p>
            )}

            <p className="mt-2 text-base font-medium text-ink">{book.author}</p>

            <div className="mt-6 flex items-baseline justify-between gap-4 border-y border-line py-4 tabular-nums">
              <div>
                <div className="text-2xl font-semibold text-ink">
                  {formatMoney(book.priceUsd, 'USD')}
                </div>
                <div className="text-xs text-ink-subtle mt-0.5">
                  ou {formatMoney(convertUsdToCdf(book.priceUsd, usdToCdfRate), 'CDF')}
                </div>
              </div>
              <div className="text-xs font-medium text-cobalt">
                Disponible immédiatement après confirmation
              </div>
            </div>

            <div className="mt-6 flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={handleAdd}
                className="flex-1 inline-flex cursor-pointer items-center justify-center gap-2 rounded-sm bg-cobalt px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-cobalt-hover min-h-[44px] whitespace-nowrap"
              >
                {justAdded ? (
                  <>
                    <Check className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                    <span>Ajouté au panier</span>
                  </>
                ) : (
                  <>
                    <ShoppingBag className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    <span>Ajouter au panier</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite(book.id)}
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-sm border px-5 py-3 text-sm font-medium transition-colors min-h-[44px] whitespace-nowrap ${
                  isFavorite
                    ? 'border-cobalt bg-cobalt-soft text-cobalt'
                    : 'border-line bg-surface text-ink hover:border-line-strong'
                }`}
              >
                <Heart
                  className="h-4 w-4"
                  strokeWidth={1.75}
                  fill={isFavorite ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
                <span>{isFavorite ? 'Enregistré' : 'Favoris'}</span>
              </button>
            </div>

            <div className="mt-8 border-b border-line flex items-center gap-6">
              <button
                type="button"
                onClick={() => setActiveTab('synopsis')}
                className={`cursor-pointer pb-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
                  activeTab === 'synopsis'
                    ? 'border-cobalt text-ink'
                    : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                Présentation
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('extrait')}
                className={`cursor-pointer pb-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
                  activeTab === 'extrait'
                    ? 'border-cobalt text-ink'
                    : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                Lire un extrait
              </button>
            </div>

            <div className="mt-4 text-[15px] leading-[1.7] text-ink-muted">
              {activeTab === 'synopsis' ? (
                <p>{book.synopsis}</p>
              ) : (
                <blockquote className="font-editorial italic text-xl leading-[1.55] text-ink">
                  {book.excerpt}
                </blockquote>
              )}
            </div>

            <div className="mt-6 border border-line bg-paper px-5 py-4">
              <p className="text-xs font-medium text-ink">Le mot du libraire</p>
              <p className="mt-1 text-sm leading-relaxed text-ink-muted">{book.librarianNote}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
