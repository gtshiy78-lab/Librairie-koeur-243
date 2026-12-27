/**
 * Canonical server-side catalog metadata and authoritative pricing.
 * Single source of truth for PDF certificate metadata and order price verification.
 * Never trust client-supplied titles, authors, publishers, or prices when issuing PDF tickets.
 */
export interface CanonicalBookEntry {
  id: string;
  title: string;
  author: string;
  publisher: string;
  year: number;
  pages: number;
  priceCdf: number;
  synopsis: string;
  excerpt: string;
}

export const OFFICIAL_CDF_PRICE_DEFAULT = 1000;

export const SERVER_CATALOG: Record<string, CanonicalBookEntry> = {
  'comment-prier': {
    id: 'comment-prier',
    title: 'Comment prier',
    author: 'Dag Heward-Mills',
    publisher: 'Parchment House',
    year: 2013,
    pages: 129,
    priceCdf: OFFICIAL_CDF_PRICE_DEFAULT,
    synopsis:
      'Guide pratique en neuf chapitres consacré à la discipline, aux formes et aux fondements bibliques de la prière chrétienne.',
    excerpt:
      'Aperçu de l’ouvrage : l’auteur montre à travers des repères bibliques comment installer une vie de prière régulière et persévérante.',
  },
};

export function getCanonicalBook(bookId: string): CanonicalBookEntry | null {
  if (!Object.prototype.hasOwnProperty.call(SERVER_CATALOG, bookId)) {
    return null;
  }
  return SERVER_CATALOG[bookId];
}

export function getCanonicalPriceCdf(bookId: string): number | null {
  const entry = getCanonicalBook(bookId);
  return entry ? entry.priceCdf : null;
}
