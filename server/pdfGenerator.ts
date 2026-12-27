import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { getServerConfig } from './config';

/**
 * Strict server-side allowlist mapping catalog book IDs to private PDF files
 * stored outside public/ and dist/. Never accepts filesystem paths from clients.
 */
const PRIVATE_BOOK_DIR = path.resolve(process.cwd(), 'private_books');
const PRIVATE_BOOK_FILES: Record<string, string> = {
  'comment-prier': 'comment-prier.pdf',
};

export interface DownloadTicketPayload {
  uid: string;
  orderId: string;
  bookId: string;
  title: string;
  author: string;
  publisher: string;
  year: number;
  synopsis: string;
  excerpt: string;
  customerName: string;
  customerEmail: string;
  exp: number;
}

export function resolvePrivateBookPath(bookId: string): string | null {
  const filename = PRIVATE_BOOK_FILES[bookId];
  if (!filename) return null;
  const resolved = path.resolve(PRIVATE_BOOK_DIR, filename);
  if (!resolved.startsWith(PRIVATE_BOOK_DIR + path.sep)) {
    return null;
  }
  return fs.existsSync(resolved) ? resolved : null;
}

export function hasPrivatePdf(bookId: string): boolean {
  return resolvePrivateBookPath(bookId) !== null;
}

function signPayload(data: string): string {
  const secret = getServerConfig().downloadTokenSecret;
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

export function createDownloadTicket(payload: Omit<DownloadTicketPayload, 'exp'>): string {
  const full: DownloadTicketPayload = {
    ...payload,
    exp: Date.now() + 2 * 60 * 1000, // 2 minutes short-lived ticket
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

export function verifyDownloadTicket(ticket: string): DownloadTicketPayload | null {
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = signPayload(encoded);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as DownloadTicketPayload;
    if (!parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Normalizes uncommon Unicode characters so StandardFonts (WinAnsi) never throw.
 */
function toWinAnsiSafe(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF\u0152\u0153\u0178\u2022\u20AC]/g, '');
}

function wrapText(text: string, maxChars: number): string[] {
  const words = toWinAnsiSafe(text).replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length <= maxChars) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawNominativeCertificatePage(
  pdfDoc: PDFDocument,
  payload: DownloadTicketPayload,
  fonts: {
    fontSerifBold: Awaited<ReturnType<PDFDocument['embedFont']>>;
    fontSerifItalic: Awaited<ReturnType<PDFDocument['embedFont']>>;
    fontSans: Awaited<ReturnType<PDFDocument['embedFont']>>;
    fontSansBold: Awaited<ReturnType<PDFDocument['embedFont']>>;
  },
  extraLines: string[] = [],
) {
  const navy = rgb(11 / 255, 30 / 255, 120 / 255);
  const indigo = rgb(59 / 255, 29 / 255, 142 / 255);
  const ink = rgb(22 / 255, 22 / 255, 20 / 255);
  const muted = rgb(90 / 255, 95 / 255, 112 / 255);
  const line = rgb(216 / 255, 221 / 255, 235 / 255);
  const softBg = rgb(241 / 255, 243 / 255, 249 / 255);

  const p1 = pdfDoc.insertPage(0, [595, 842]);
  p1.drawRectangle({ x: 40, y: 40, width: 515, height: 762, borderWidth: 1, borderColor: line });
  p1.drawText('LIBRAIRIE KŒUR', {
    x: 68,
    y: 742,
    size: 12,
    font: fonts.fontSansBold,
    color: navy,
  });
  p1.drawText('ÉDITION NUMÉRIQUE PERSONNALISÉE · RDC', {
    x: 68,
    y: 724,
    size: 8.5,
    font: fonts.fontSans,
    color: muted,
  });

  p1.drawLine({ start: { x: 68, y: 696 }, end: { x: 152, y: 696 }, thickness: 2, color: indigo });

  let yTitle = 620;
  for (const tLine of wrapText(payload.title, 26)) {
    p1.drawText(tLine, { x: 68, y: yTitle, size: 32, font: fonts.fontSerifBold, color: ink });
    yTitle -= 38;
  }

  p1.drawText(toWinAnsiSafe(payload.author), {
    x: 68,
    y: yTitle - 12,
    size: 16,
    font: fonts.fontSerifItalic,
    color: muted,
  });

  p1.drawText(toWinAnsiSafe(`${payload.publisher} · ${payload.year}`), {
    x: 68,
    y: yTitle - 40,
    size: 10.5,
    font: fonts.fontSans,
    color: muted,
  });

  let yExtra = yTitle - 72;
  for (const infoLine of extraLines) {
    for (const wrapped of wrapText(infoLine, 72)) {
      p1.drawText(wrapped, {
        x: 68,
        y: yExtra,
        size: 9.5,
        font: fonts.fontSans,
        color: muted,
      });
      yExtra -= 15;
    }
  }

  // License block
  p1.drawRectangle({
    x: 68,
    y: 120,
    width: 459,
    height: 118,
    color: softBg,
    borderWidth: 0.75,
    borderColor: line,
  });
  p1.drawText('LICENCE DE LECTURE NOMINATIVE', {
    x: 84,
    y: 212,
    size: 8.5,
    font: fonts.fontSansBold,
    color: indigo,
  });
  p1.drawText(toWinAnsiSafe(`Titulaire : ${payload.customerName}`), {
    x: 84,
    y: 188,
    size: 10,
    font: fonts.fontSans,
    color: ink,
  });
  p1.drawText(toWinAnsiSafe(`Compte : ${payload.customerEmail}`), {
    x: 84,
    y: 170,
    size: 10,
    font: fonts.fontSans,
    color: muted,
  });
  p1.drawText(toWinAnsiSafe(`Commande vérifiée : ${payload.orderId}`), {
    x: 84,
    y: 152,
    size: 10,
    font: fonts.fontSans,
    color: muted,
  });
  p1.drawText(
    'Toute reproduction ou redistribution publique de ce fichier est interdite.',
    {
      x: 84,
      y: 132,
      size: 8.5,
      font: fonts.fontSans,
      color: muted,
    },
  );

  const watermark = toWinAnsiSafe(
    `Exemplaire personnel · ${payload.customerName} (${payload.customerEmail}) · Commande ${payload.orderId}`,
  ).slice(0, 96);
  p1.drawLine({ start: { x: 56, y: 58 }, end: { x: 539, y: 58 }, thickness: 0.6, color: line });
  p1.drawText(watermark, { x: 56, y: 42, size: 7.5, font: fonts.fontSans, color: muted });
  p1.drawText('Certificat', { x: 498, y: 42, size: 7.5, font: fonts.fontSans, color: muted });
}

/**
 * Generates a nominatively watermarked PDF edition on the fly (never stored at a public URL).
 * When a private master PDF exists in private_books/, it loads the real book, prepends a
 * nominative certificate page, and stamps a discreet footer watermark on every page.
 */
export async function generatePersonalizedPdf(payload: DownloadTicketPayload): Promise<Uint8Array> {
  const privatePdfPath = resolvePrivateBookPath(payload.bookId);

  if (privatePdfPath) {
    const sourceBytes = await fs.promises.readFile(privatePdfPath);
    const pdfDoc = await PDFDocument.load(sourceBytes, { updateMetadata: false });
    pdfDoc.setTitle(toWinAnsiSafe(`${payload.title} — Librairie Kœur`));
    pdfDoc.setAuthor(toWinAnsiSafe(payload.author));
    pdfDoc.setSubject(toWinAnsiSafe(`Exemplaire nominatif — Commande ${payload.orderId}`));
    pdfDoc.setProducer('Librairie Kœur');

    const fontSerifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
    const fontSerifItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
    const fontSans = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontSansBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const muted = rgb(95 / 255, 98 / 255, 110 / 255);
    const watermark = toWinAnsiSafe(
      `Exemplaire personnel · ${payload.customerName} · Commande ${payload.orderId} · Redistribution interdite`,
    ).slice(0, 105);

    // Stamp discreet nominative watermark at the bottom-left of every original page
    const originalPages = pdfDoc.getPages();
    for (const page of originalPages) {
      const { width } = page.getSize();
      page.drawText(watermark, {
        x: Math.min(28, width * 0.05),
        y: 12,
        size: 6.5,
        font: fontSans,
        color: muted,
        opacity: 0.72,
      });
    }

    const extraNotes =
      payload.bookId === 'comment-prier'
        ? [
            'Titre original : How to Pray · Traduit par Professional Translations, Inc.',
            'ISBN : 978-9988-8552-4-6 · 7e impression en 2018 · 129 pages',
            'Copyright © 2013 Dag Heward-Mills — Tous droits réservés.',
          ]
        : [];

    drawNominativeCertificatePage(
      pdfDoc,
      payload,
      { fontSerifBold, fontSerifItalic, fontSans, fontSansBold },
      extraNotes,
    );

    return pdfDoc.save();
  }

  // Fallback for catalog entries that do not yet have an attached master PDF
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toWinAnsiSafe(`${payload.title} — Librairie Kœur`));
  pdfDoc.setAuthor(toWinAnsiSafe(payload.author));
  pdfDoc.setSubject(toWinAnsiSafe(`Exemplaire nominatif — Commande ${payload.orderId}`));
  pdfDoc.setProducer('Librairie Kœur');

  const fontSerif = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const fontSerifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const fontSerifItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const fontSans = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontSansBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const cobalt = rgb(17 / 255, 42 / 255, 140 / 255);
  const ink = rgb(22 / 255, 22 / 255, 20 / 255);
  const muted = rgb(95 / 255, 98 / 255, 110 / 255);
  const line = rgb(220 / 255, 223 / 255, 232 / 255);

  const watermark = toWinAnsiSafe(
    `Exemplaire personnel · ${payload.customerName} (${payload.customerEmail}) · Commande ${payload.orderId}`,
  ).slice(0, 95);

  drawNominativeCertificatePage(pdfDoc, payload, {
    fontSerifBold,
    fontSerifItalic,
    fontSans,
    fontSansBold,
  });

  // Page 2: Présentation & Extrait littéraire
  const p2 = pdfDoc.addPage([595, 842]);
  p2.drawText(toWinAnsiSafe("Présentation de l'ouvrage"), {
    x: 56,
    y: 770,
    size: 18,
    font: fontSerifBold,
    color: ink,
  });
  p2.drawLine({ start: { x: 56, y: 758 }, end: { x: 539, y: 758 }, thickness: 0.75, color: line });

  let yBody = 726;
  for (const sLine of wrapText(payload.synopsis, 78)) {
    p2.drawText(sLine, { x: 56, y: yBody, size: 12, font: fontSerif, color: ink });
    yBody -= 19;
  }

  yBody -= 26;
  p2.drawText(toWinAnsiSafe("Extrait d'ouverture"), {
    x: 56,
    y: yBody,
    size: 15,
    font: fontSerifBold,
    color: cobalt,
  });
  yBody -= 28;
  for (const eLine of wrapText(payload.excerpt, 66)) {
    p2.drawText(eLine, { x: 72, y: yBody, size: 13, font: fontSerifItalic, color: ink });
    yBody -= 21;
  }

  yBody -= 32;
  const note =
    'Ce fichier PDF est généré dynamiquement à la demande par Librairie Kœur pour votre commande vérifiée. Merci de soutenir la lecture numérique en République démocratique du Congo.';
  for (const nLine of wrapText(note, 82)) {
    p2.drawText(nLine, { x: 56, y: yBody, size: 10.5, font: fontSans, color: muted });
    yBody -= 16;
  }
  p2.drawLine({ start: { x: 56, y: 58 }, end: { x: 539, y: 58 }, thickness: 0.6, color: line });
  p2.drawText(watermark, { x: 56, y: 42, size: 7.5, font: fontSans, color: muted });
  p2.drawText('Page 2', { x: 505, y: 42, size: 7.5, font: fontSans, color: muted });

  return pdfDoc.save();
}

