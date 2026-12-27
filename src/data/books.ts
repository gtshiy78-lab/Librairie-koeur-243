import { Book, BookCategory } from '../types';

export const CATEGORIES: Array<'Tout' | BookCategory> = [
  'Tout',
  'Spiritualité',
  'Romans',
  'Essais & Histoire',
  'Poésie',
  'Beaux-livres',
  'Jeunesse',
];

export const USD_TO_CDF_RATE = 2850;
export const OFFICIAL_CDF_PRICE = 1000;

/**
 * Catalogue officiel de Librairie Kœur.
 * Un seul ouvrage officiel est publié à ce jour : « Comment prier » au prix exact de 1 000 FC.
 * La structure reste prête pour accueillir de futurs titres sans refonte.
 */
export const BOOKS: Book[] = [
  {
    id: 'comment-prier',
    title: 'Comment prier',
    originalTitle: 'How to Pray',
    author: 'Dag Heward-Mills',
    translator: 'Professional Translations, Inc.',
    editionNote: '1re édition française (2013) · 7e impression (2018)',
    category: 'Spiritualité',
    publisher: 'Parchment House',
    year: 2013,
    pages: 129,
    isbn: '978-9988-8552-4-6',
    format: 'PDF numérique intégral (129 p.)',
    language: 'Français',
    priceCdf: OFFICIAL_CDF_PRICE,
    priceUsd: 0.35,
    isTestPrice: false,
    hasAttachedPdf: true,
    rightsNote:
      'Œuvre protégée par le droit d’auteur (Parchment House, 2013). Toute reproduction ou redistribution non autorisée est interdite.',
    chapters: [
      { number: 1, title: 'Si vous êtes trop occupé pour prier, alors vous êtes trop occupé', page: 4 },
      { number: 2, title: 'Pourquoi la prière est mystérieuse', page: 17 },
      { number: 3, title: 'Que se passe-t-il quand vous ne priez pas', page: 32 },
      { number: 4, title: 'Comment parler à un personnage très important', page: 45 },
      { number: 5, title: 'Comment prier en langues peut vous aider', page: 60 },
      { number: 6, title: 'Les trois plus grands sujets de prière', page: 69 },
      { number: 7, title: 'Comment prier avec toutes sortes de prières', page: 95 },
      { number: 8, title: 'Dieu exauce-t-il toutes nos prières ?', page: 103 },
      { number: 9, title: 'Douze étapes pour une prière exaucée à cent pour cent', page: 105 },
    ],
    stockCount: 99,
    featured: true,
    editorialTag: 'Édition numérique officielle',
    imageUrl: '/covers/comment-prier.jpg',
    jacketTheme: 'cobalt',
    synopsis:
      'Guide pratique en neuf chapitres consacré à la régularité, aux formes et aux repères bibliques de la prière chrétienne (citations issues de la version Louis Segond). L’auteur y aborde la discipline quotidienne, la persévérance, la prière en langues, les grands sujets d’intercession et douze principes concrets.',
    excerpt:
      'Aperçu (Chapitre 1, p. 4–16) : à travers l’exemple biblique de Daniel, l’auteur rappelle pourquoi une vie de prière régulière garde sa place prioritaire malgré les responsabilités et le manque de temps.',
    librarianNote:
      'Édition intégrale de 129 pages livrée en PDF nominatif après confirmation de votre paiement Mobile Money (1 000 FC).',
  },
];

export function formatUsd(amount: number): string {
  return `${amount.toFixed(2).replace('.', ',')} $`;
}

export function formatCdfExact(amountCdf: number): string {
  return `${Math.round(amountCdf).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FC`;
}
