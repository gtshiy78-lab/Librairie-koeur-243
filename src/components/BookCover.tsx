import { useState } from 'react';
import { Book, JacketTheme } from '../types';

interface BookCoverProps {
  book: Book;
  size?: 'card' | 'thumb' | 'detail';
  preferJacket?: boolean;
}

const JACKET_PALETTES: Record<
  JacketTheme,
  { bg: string; border: string; text: string; muted: string; rule: string; band: string }
> = {
  ivory: {
    bg: 'bg-[#F5F2EB]',
    border: 'border-[#DDD7CA]',
    text: 'text-[#1E1C18]',
    muted: 'text-[#5F5A50]',
    rule: 'border-[#C9C1B2]',
    band: 'bg-[#1B3B82]',
  },
  cobalt: {
    bg: 'bg-[#1B366D]',
    border: 'border-[#162C59]',
    text: 'text-[#F5F4F0]',
    muted: 'text-[#C5D1E8]',
    rule: 'border-[#4D6699]',
    band: 'bg-[#E8E2D5]',
  },
  charcoal: {
    bg: 'bg-[#222325]',
    border: 'border-[#17181A]',
    text: 'text-[#F3F1EC]',
    muted: 'text-[#B8B6B0]',
    rule: 'border-[#4C4D50]',
    band: 'bg-[#D6CFC0]',
  },
  slate: {
    bg: 'bg-[#314252]',
    border: 'border-[#253340]',
    text: 'text-[#F4F3EF]',
    muted: 'text-[#C2CDD6]',
    rule: 'border-[#5D7080]',
    band: 'bg-[#E7E3D9]',
  },
  moss: {
    bg: 'bg-[#2F4136]',
    border: 'border-[#233229]',
    text: 'text-[#F4F2EC]',
    muted: 'text-[#C3CFC6]',
    rule: 'border-[#5B7062]',
    band: 'bg-[#E3DCCD]',
  },
  sand: {
    bg: 'bg-[#E7E1D5]',
    border: 'border-[#CFC7B7]',
    text: 'text-[#1D1B17]',
    muted: 'text-[#5C564A]',
    rule: 'border-[#B8AF9C]',
    band: 'bg-[#2A2926]',
  },
  burgundy: {
    bg: 'bg-[#5A262B]',
    border: 'border-[#451B1F]',
    text: 'text-[#F6F2ED]',
    muted: 'text-[#DEC5C8]',
    rule: 'border-[#8C5459]',
    band: 'bg-[#ECE6DB]',
  },
  ochre: {
    bg: 'bg-[#8F6526]',
    border: 'border-[#734F1B]',
    text: 'text-[#FAF6EE]',
    muted: 'text-[#EFE1C6]',
    rule: 'border-[#BA9458]',
    band: 'bg-[#1D1B17]',
  },
};

export function BookCover({ book, size = 'card', preferJacket = false }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const showImage = Boolean(book.imageUrl && !imgFailed && !preferJacket);
  const palette = JACKET_PALETTES[book.jacketTheme];

  if (showImage) {
    const preserveFullFrame = Boolean(book.hasAttachedPdf);
    return (
      <div
        className={`relative aspect-[3/4] w-full overflow-hidden rounded-lg border border-line ${
          preserveFullFrame ? 'bg-[#F8FAFC] p-1.5' : 'bg-mat'
        }`}
      >
        <img
          src={book.imageUrl}
          alt={`Couverture de ${book.title} par ${book.author}`}
          referrerPolicy="no-referrer"
          loading={size === 'detail' ? 'eager' : 'lazy'}
          onError={() => setImgFailed(true)}
          className={`h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.03] ${
            preserveFullFrame ? 'object-contain rounded-[4px]' : 'object-cover'
          }`}
        />
      </div>
    );
  }

  if (size === 'thumb') {
    return (
      <div
        className={`relative aspect-[3/4] w-full overflow-hidden rounded-md border ${palette.bg} ${palette.border} ${palette.text} jacket-paper flex flex-col justify-between p-2 select-none`}
      >
        <div className={`h-0.5 w-4 ${palette.band}`} />
        <p className="font-editorial text-[10px] leading-[1.1] font-semibold line-clamp-3">
          {book.title}
        </p>
        <span className={`text-[8px] truncate ${palette.muted}`}>{book.author}</span>
      </div>
    );
  }

  const isDetail = size === 'detail';

  return (
    <div
      className={`relative aspect-[3/4] w-full overflow-hidden rounded-lg border ${palette.bg} ${palette.border} ${palette.text} jacket-paper transition-transform duration-300 ease-out ${
        isDetail ? 'p-8 sm:p-10' : 'p-5 sm:p-6 group-hover:-translate-y-0.5'
      } flex flex-col justify-between select-none`}
    >
      {/* Subtle spine crease */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-3 w-px bg-black/10"
      />

      {/* Inner editorial frame */}
      <div
        className={`relative z-10 flex h-full flex-col justify-between border ${palette.rule} ${
          isDetail ? 'p-6 sm:p-7' : 'p-4'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <span
            className={`text-[10px] tracking-[0.12em] uppercase ${palette.muted} leading-tight`}
          >
            {book.publisher}
          </span>
          <span className={`text-[10px] tabular-nums ${palette.muted}`}>{book.year}</span>
        </div>

        <div className="my-auto py-4">
          <div className={`mb-4 h-px w-8 ${palette.band}`} />
          <p
            className={`font-editorial font-semibold tracking-[-0.01em] balance-text ${
              isDetail
                ? 'text-3xl sm:text-4xl leading-[1.06]'
                : 'text-xl sm:text-[22px] leading-[1.12]'
            }`}
          >
            {book.title}
          </p>
          {book.subtitle && isDetail && (
            <p className={`mt-2.5 font-editorial italic text-base ${palette.muted}`}>
              {book.subtitle}
            </p>
          )}
          <p
            className={`mt-3 ${isDetail ? 'text-sm' : 'text-xs'} font-medium tracking-[0.02em] ${
              palette.muted
            }`}
          >
            {book.author}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className={`text-[10px] tracking-[0.06em] ${palette.muted}`}>
            {book.category}
          </span>
          <span className={`text-[10px] tabular-nums ${palette.muted}`}>K243</span>
        </div>
      </div>
    </div>
  );
}
