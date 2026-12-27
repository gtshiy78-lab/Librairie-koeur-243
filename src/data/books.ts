import { Book, BookCategory, LiteraryEvent } from '../types';

export const STORE_MEDIA = {
  hero: '/src/assets/images/hero_librairie_koeur_1798141870156.jpg',
  readingRoom: '/src/assets/images/maison_salon_lecture_1798141869389.jpg',
};

export const CATEGORIES: Array<'Tout' | BookCategory> = [
  'Tout',
  'Spiritualité',
  'Romans',
  'Essais & Histoire',
  'Poésie',
  'Beaux-livres',
  'Jeunesse',
];

export const FREE_DELIVERY_THRESHOLD_USD = 50;
export const KINSHASA_DELIVERY_FEE_USD = 3;
export const USD_TO_CDF_RATE = 2850;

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
    priceUsd: 5,
    isTestPrice: true,
    hasAttachedPdf: true,
    rightsNote:
      'Œuvre protégée par le droit d’auteur (Parchment House, 2013). Reproduction et redistribution interdites sans autorisation écrite de l’auteur.',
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
    editorialTag: 'Premier livre officiel',
    imageUrl: '/covers/comment-prier.jpg',
    jacketTheme: 'cobalt',
    synopsis:
      'Guide pratique et structuré en neuf chapitres consacré à la discipline, aux formes et aux fondements bibliques de la prière chrétienne (références tirées de la version Louis Segond). L’auteur y aborde la régularité de la prière dans la vie quotidienne, la persévérance, la prière en langues, les grands sujets d’intercession et douze repères pratiques.',
    excerpt:
      'Aperçu de l’ouvrage (Chapitre 1, p. 4–16) : l’auteur s’appuie sur l’exemple biblique de Daniel pour montrer pourquoi la prière régulière demeure prioritaire, quelles que soient les responsabilités et le rythme de vie.',
    librarianNote:
      'Premier ouvrage de test intégré avec sa couverture officielle et son fichier PDF complet (129 pages) protégé côté serveur. Prix affiché à titre provisoire pour les tests.',
  },
  {
    id: 'fleuve-memoire',
    title: 'Le Fleuve et la Mémoire',
    subtitle: 'Traversées d’une rive à l’autre',
    author: 'Nadine Mbayo',
    category: 'Romans',
    publisher: 'Éditions du Pool',
    year: 2026,
    pages: 312,
    isbn: '978-2-494012-18-4',
    format: '14 × 21 cm',
    language: 'Français',
    priceUsd: 22,
    hardcoverPriceUsd: 34,
    stockCount: 9,
    featured: true,
    editorialTag: 'Coup de cœur',
    imageUrl: '/src/assets/images/cover_fleuve_memoire_1798141869284.jpg',
    jacketTheme: 'slate',
    synopsis:
      'De Kisangani à Kinshasa, deux sœurs héritent d’un carnet de bord tenu par leur grand-père capitaine de barge. Au fil du courant, les lettres effacées par l’humidité révèlent les silences d’une famille et la force tranquille de ceux qui réinventent le fleuve chaque matin.',
    excerpt:
      '« Le matin sur l’eau ne commence pas avec le soleil, mais avec la rumeur basse des moteurs qui se répondent d’une berge à l’autre. Grand-père disait qu’un fleuve retient les voix mieux que les archives. »',
    librarianNote:
      'Une prose ample et lumineuse, où chaque méandre devient une page de mémoire intime.',
  },
  {
    id: 'nuits-gombe',
    title: 'Les Nuits de la Gombe',
    subtitle: 'Chroniques après la pluie',
    author: 'Patrick Kalala',
    category: 'Romans',
    publisher: 'Cahiers du Boulevard',
    year: 2025,
    pages: 268,
    isbn: '978-2-494012-09-2',
    format: '13,5 × 20,5 cm',
    language: 'Français',
    priceUsd: 19,
    hardcoverPriceUsd: 29,
    stockCount: 6,
    featured: true,
    editorialTag: 'Nouveauté',
    imageUrl: '/src/assets/images/cover_nuits_gombe_1798141870024.jpg',
    jacketTheme: 'cobalt',
    synopsis:
      'Sous les averses de novembre, un architecte urbain parcourt Kinshasa à la recherche des façades modernistes menacées d’oubli. Ses rencontres nocturnes — disquaire, bouquiniste, gardienne de cinéma — tissent un portrait sensible et vibrant de la métropole.',
    excerpt:
      '« Après l’orage, l’asphalte du boulevard garde la couleur des balcons allumés. On croit marcher seul, puis un vieux disque de rumba franchit un store entrouvert et vous rend la ville entière. »',
    librarianNote:
      'Le roman nocturne le plus juste que nous ayons lu sur Kinshasa cette année.',
  },
  {
    id: 'chroniques-hautes-terres',
    title: 'Chroniques des Hautes Terres',
    subtitle: 'Carnets du Kivu',
    author: 'Clarisse Bahati',
    category: 'Essais & Histoire',
    publisher: 'Atelier Méridien',
    year: 2025,
    pages: 224,
    isbn: '978-2-494012-31-3',
    format: '14,5 × 22 cm',
    language: 'Français',
    priceUsd: 24,
    hardcoverPriceUsd: 36,
    stockCount: 4,
    featured: true,
    editorialTag: 'Édition limitée',
    imageUrl: '/src/assets/images/cover_memoires_kivu_1798141869794.jpg',
    jacketTheme: 'moss',
    synopsis:
      'Mêlant récit de marche, archives familiales et entretiens avec des botanistes et artisans du thé, Clarisse Bahati propose une traversée documentaire des collines de l’Est, loin des clichés, attentive à la patience du vivant et aux savoirs transmis.',
    excerpt:
      '« À l’aube, les crêtes sortent de la brume par paliers successifs. Celui qui prend le temps de regarder comprend que la géographie n’est jamais muette : elle porte les sentiers des anciennes alliances. »',
    librarianNote:
      'Un texte nécessaire, écrit à hauteur d’homme et de paysage.',
  },
  {
    id: 'geometries-raphia',
    title: 'Géométries du Raphia',
    subtitle: 'Textiles et mémoires kuba',
    author: 'Samuel Tshimanga & Mireille K.',
    category: 'Beaux-livres',
    publisher: 'Koeur Éditions',
    year: 2026,
    pages: 196,
    isbn: '978-2-494012-44-3',
    format: '22 × 28 cm',
    language: 'Français',
    priceUsd: 42,
    hardcoverPriceUsd: 58,
    stockCount: 3,
    featured: true,
    editorialTag: 'Tirage numéroté',
    imageUrl: '/src/assets/images/cover_tissages_kongo_1798141871254.jpg',
    jacketTheme: 'charcoal',
    synopsis:
      'Monographie richement documentée consacrée aux velours du Kasaï et aux broderies géométriques en fibre de raphia. Des motifs séculaires y sont analysés comme un véritable langage mathématique, poétique et architectural.',
    excerpt:
      '« Chaque losange, chaque brisure de ligne obéit à une respiration propre. Le tissu ne répète jamais deux fois le même silence : c’est là que réside sa modernité absolue. »',
    librarianNote:
      'Notre plus beau volume relié de la saison, imprimé sur papier mat d’archive.',
  },
  {
    id: 'lettres-matonge',
    title: 'Lettres de Matonge',
    author: 'Didier Nzuzi',
    category: 'Romans',
    publisher: 'Éditions du Pool',
    year: 2024,
    pages: 240,
    isbn: '978-2-494012-03-0',
    format: '13,5 × 20,5 cm',
    language: 'Français',
    priceUsd: 16,
    stockCount: 11,
    featured: false,
    jacketTheme: 'ivory',
    synopsis:
      'Correspondance fictive entre un jeune libraire resté au quartier et son ami parti étudier à Bruxelles. Au gré des cassettes envoyées et des livres prêtés, se dessine une amitié fidèle et l’humour tendre du quotidien.',
    excerpt:
      '« Je t’envoie deux recueils et le numéro du journal de dimanche. Garde les marges propres si tu peux, mais j’aime bien deviner où tu t’es arrêté pour rire. »',
    librarianNote:
      'Un roman chaleureux qui se lit d’une traite, le sourire aux lèvres.',
  },
  {
    id: 'poetique-manguiers',
    title: 'À l’ombre des manguiers',
    author: 'Bénédicte Ilunga',
    category: 'Poésie',
    publisher: 'Presses de la Savane',
    year: 2025,
    pages: 128,
    isbn: '978-2-494012-22-1',
    format: '12,5 × 19 cm',
    language: 'Français',
    priceUsd: 14,
    stockCount: 14,
    featured: false,
    jacketTheme: 'burgundy',
    synopsis:
      'Cinquante-deux poèmes courts écrits au rythme des saisons sèches et des pluies. La langue française y accueille naturellement les cadences du lingala et la précision musicale des cours intérieures.',
    excerpt:
      '« Sous la feuille épaisse / la lumière hésite et se pose / comme une pièce de monnaie / dans la paume d’un enfant endormi. »',
    librarianNote:
      'Une voix poétique délicate, idéale à offrir ou à garder près du lit.',
  },
  {
    id: 'histoire-rumba',
    title: 'Une histoire intime de la rumba',
    author: 'Jean-Baptiste Mukendi',
    category: 'Essais & Histoire',
    publisher: 'Cahiers du Boulevard',
    year: 2024,
    pages: 344,
    isbn: '978-2-494012-11-5',
    format: '15 × 23 cm',
    language: 'Français',
    priceUsd: 26,
    hardcoverPriceUsd: 38,
    stockCount: 7,
    featured: false,
    jacketTheme: 'cobalt',
    synopsis:
      'Des premiers studios d’enregistrement des années 1940 au classement au patrimoine immatériel de l’humanité, cet essai retrace comment la rumba congolaise a accompagné les espoirs, les débats et les grandes nuits de tout un continent.',
    excerpt:
      '« Avant d’être une danse, la rumba fut un laboratoire de liberté : deux guitares qui conversent, un souffle qui s’étire, et tout un quartier qui apprend à se raconter. »',
    librarianNote:
      'Indispensable pour comprendre l’âme musicale de Kinshasa et Brazzaville.',
  },
  {
    id: 'atlas-architectures',
    title: 'Béton tropical & lumière',
    author: 'Hélène Kasongo',
    category: 'Beaux-livres',
    publisher: 'Atelier Méridien',
    year: 2025,
    pages: 210,
    isbn: '978-2-494012-27-6',
    format: '21 × 27 cm',
    language: 'Français',
    priceUsd: 38,
    hardcoverPriceUsd: 52,
    stockCount: 5,
    featured: false,
    jacketTheme: 'sand',
    synopsis:
      'Une exploration photographique et critique des brise-soleil, coursives et villas modernistes d’Afrique centrale entre 1955 et 1978, quand l’architecture dialoguait avec le vent, la pluie et les ombres portées.',
    excerpt:
      '« Dessiner un mur sous l’équateur, c’est d’abord dessiner une manière de laisser passer l’air sans perdre la douceur de l’ombre. »',
    librarianNote:
      'Un regard neuf sur le patrimoine bâti de nos villes.',
  },
  {
    id: 'petit-lion-kasa',
    title: 'L’Oiseau qui collectionnait les mots',
    author: 'Grâce Luyindula',
    category: 'Jeunesse',
    publisher: 'Petite Rive',
    year: 2026,
    pages: 64,
    isbn: '978-2-494012-50-4',
    format: '18 × 24 cm',
    language: 'Français',
    priceUsd: 15,
    stockCount: 18,
    featured: false,
    jacketTheme: 'ochre',
    synopsis:
      'Chaque matin, un petit tisserin recueille un mot tombé d’un marché ou d’une cour d’école pour bâtir son nid. Album poétique destiné aux jeunes lecteurs dès 6 ans, qui célèbre le plaisir d’écouter et d’inventer.',
    excerpt:
      '« Ce jour-là, il rapporta un mot tout rond qui sentait le pain chaud. Il le glissa près de la fenêtre pour que les poussins apprennent à rêver. »',
    librarianNote:
      'Un vrai succès du mercredi auprès des enfants et des parents.',
  },
  {
    id: 'carnet-exil',
    title: 'D’un rivage sans bord',
    author: 'Serge Mwamba',
    category: 'Poésie',
    publisher: 'Presses de la Savane',
    year: 2023,
    pages: 144,
    isbn: '978-2-494012-01-6',
    format: '12,5 × 19 cm',
    language: 'Français',
    priceUsd: 13,
    stockCount: 8,
    featured: false,
    jacketTheme: 'slate',
    synopsis:
      'Un recueil grave et lumineux sur l’éloignement, les langues que l’on mélange et la géographie intérieure que chacun emporte dans sa valise.',
    excerpt:
      '« On ne quitte jamais vraiment une ville : on change seulement l’heure à laquelle on écoute la pluie tomber sur son toit. »',
    librarianNote:
      'Des vers sobres, tenus, d’une grande justesse émotionnelle.',
  },
  {
    id: 'penser-commun',
    title: 'Le Goût du commun',
    author: 'Thierry Kabongo',
    category: 'Essais & Histoire',
    publisher: 'Koeur Éditions',
    year: 2026,
    pages: 204,
    isbn: '978-2-494012-48-1',
    format: '14 × 21 cm',
    language: 'Français',
    priceUsd: 18,
    stockCount: 10,
    featured: false,
    jacketTheme: 'charcoal',
    synopsis:
      'Réflexion accessible et documentée sur les solidarités urbaines, les coopératives de lecture et les espaces culturels indépendants qui font tenir nos villes ensemble.',
    excerpt:
      '« Ouvrir une bibliothèque ou une librairie de quartier n’est pas un luxe : c’est offrir à l’attention collective un lieu où elle peut ralentir. »',
    librarianNote:
      'Un essai clair et stimulant qui rejoint la mission même de notre maison.',
  },
  {
    id: 'contes-nuit-claire',
    title: 'Contes de la nuit claire',
    author: 'Esther Mutombo',
    category: 'Jeunesse',
    publisher: 'Petite Rive',
    year: 2025,
    pages: 96,
    isbn: '978-2-494012-36-8',
    format: '16 × 22 cm',
    language: 'Français',
    priceUsd: 16,
    stockCount: 12,
    featured: false,
    jacketTheme: 'moss',
    synopsis:
      'Sept histoires courtes inspirées des veillées familiales, où la tortue patiente, la rivière malicieuse et les étoiles curieuses invitent à grandir en douceur.',
    excerpt:
      '« Quand la lune s’arrête juste au-dessus du palmier, grand-mère referme son éventail et la pièce devient soudain grande comme une forêt. »',
    librarianNote:
      'À lire à voix haute, dès 7 ans, avant de s’endormir.',
  },
];

export const LITERARY_EVENTS: LiteraryEvent[] = [
  {
    id: 'evt-mbayo',
    dateLabel: 'Sam. 16 janv.',
    time: '16h30',
    title: 'Rencontre & signature autour de Le Fleuve et la Mémoire',
    guest: 'Nadine Mbayo',
    kind: 'Lecture',
    location: 'Salon de lecture, Gombe',
    seatsLeft: 14,
  },
  {
    id: 'evt-rumba',
    dateLabel: 'Jeu. 21 janv.',
    time: '18h00',
    title: 'Écoute commentée : archives et paroles de la rumba',
    guest: 'Jean-Baptiste Mukendi',
    kind: 'Soirée d’écoute',
    location: 'Cour intérieure, Gombe',
    seatsLeft: 9,
  },
  {
    id: 'evt-jeunesse',
    dateLabel: 'Mer. 27 janv.',
    time: '14h30',
    title: 'Atelier de contes et de fabrication de carnets',
    guest: 'Grâce Luyindula',
    kind: 'Jeunesse',
    location: 'Table des enfants, Gombe',
    seatsLeft: 11,
  },
];

export function formatUsd(amount: number): string {
  return `${amount.toFixed(2).replace('.', ',')} $`;
}

export function formatCdfApprox(amountUsd: number): string {
  const cdf = Math.round((amountUsd * USD_TO_CDF_RATE) / 500) * 500;
  return `${cdf.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FC`;
}
