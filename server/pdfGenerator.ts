import crypto from 'crypto';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { getServerConfig } from './config';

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

function wrapText(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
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

/**
 * Generates a nominatively watermarked PDF edition on the fly (never stored at a public URL).
 */
export async function generatePersonalizedPdf(payload: DownloadTicketPayload): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`${payload.title} — Librairie Kœur`);
  pdfDoc.setAuthor(payload.author);
  pdfDoc.setSubject(`Exemplaire nominatif — Commande ${payload.orderId}`);
  pdfDoc.setProducer('Librairie Kœur');

  const fontSerif = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const fontSerifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const fontSerifItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const fontSans = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const cobalt = rgb(27 / 255, 59 / 255, 130 / 255);
  const ink = rgb(22 / 255, 22 / 255, 20 / 255);
  const muted = rgb(95 / 255, 94 / 255, 89 / 255);
  const line = rgb(220 / 255, 219 / 255, 212 / 255);

  const watermark = `Exemplaire personnel · ${payload.customerName} (${payload.customerEmail}) · Commande ${payload.orderId}`;

  const addWatermarkAndFooter = (page: ReturnType<typeof pdfDoc.addPage>, pageNum: number) => {
    page.drawLine({ start: { x: 56, y: 58 }, end: { x: 539, y: 58 }, thickness: 0.6, color: line });
    page.drawText(watermark.slice(0, 95), {
      x: 56,
      y: 42,
      size: 7.5,
      font: fontSans,
      color: muted,
    });
    page.drawText(`Page ${pageNum}`, {
      x: 505,
      y: 42,
      size: 7.5,
      font: fontSans,
      color: muted,
    });
  };

  // Page 1: Cover & Nominative Certificate
  const p1 = pdfDoc.addPage([595, 842]);
  p1.drawRectangle({ x: 40, y: 40, width: 515, height: 762, borderWidth: 1, borderColor: line });
  p1.drawText('LIBRAIRIE KŒUR', {
    x: 68,
    y: 742,
    size: 11,
    font: fontSans,
    color: cobalt,
  });
  p1.drawText('ÉDITION NUMÉRIQUE PERSONNALISÉE', {
    x: 68,
    y: 724,
    size: 8.5,
    font: fontSans,
    color: muted,
  });

  p1.drawLine({ start: { x: 68, y: 696 }, end: { x: 140, y: 696 }, thickness: 1.5, color: cobalt });

  let yTitle = 620;
  for (const tLine of wrapText(payload.title, 26)) {
    p1.drawText(tLine, { x: 68, y: yTitle, size: 32, font: fontSerifBold, color: ink });
    yTitle -= 38;
  }

  p1.drawText(payload.author, {
    x: 68,
    y: yTitle - 12,
    size: 16,
    font: fontSerifItalic,
    color: muted,
  });

  p1.drawText(`${payload.publisher} · ${payload.year}`, {
    x: 68,
    y: yTitle - 40,
    size: 10.5,
    font: fontSans,
    color: muted,
  });

  // License block
  p1.drawRectangle({
    x: 68,
    y: 120,
    width: 459,
    height: 110,
    color: rgb(247 / 255, 247 / 255, 245 / 255),
    borderWidth: 0.75,
    borderColor: line,
  });
  p1.drawText('LICENCE DE LECTURE NOMINATIVE', {
    x: 84,
    y: 204,
    size: 8.5,
    font: fontSans,
    color: cobalt,
  });
  p1.drawText(`Titulaire : ${payload.customerName}`, {
    x: 84,
    y: 182,
    size: 10,
    font: fontSans,
    color: ink,
  });
  p1.drawText(`Compte : ${payload.customerEmail}`, {
    x: 84,
    y: 164,
    size: 10,
    font: fontSans,
    color: muted,
  });
  p1.drawText(`Commande vérifiée : ${payload.orderId}`, {
    x: 84,
    y: 146,
    size: 10,
    font: fontSans,
    color: muted,
  });
  p1.drawText('La redistribution publique de ce fichier est interdite.', {
    x: 84,
    y: 130,
    size: 8.5,
    font: fontSans,
    color: muted,
  });
  addWatermarkAndFooter(p1, 1);

  // Page 2: Présentation & Extrait littéraire
  const p2 = pdfDoc.addPage([595, 842]);
  p2.drawText('Présentation de l’ouvrage', {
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
  p2.drawText('Extrait d’ouverture', {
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
    'Ce fichier PDF est généré dynamiquement à la demande par Librairie Kœur pour votre commande vérifiée. Merci de soutenir la création littéraire indépendante en République démocratique du Congo.';
  for (const nLine of wrapText(note, 82)) {
    p2.drawText(nLine, { x: 56, y: yBody, size: 10.5, font: fontSans, color: muted });
    yBody -= 16;
  }
  addWatermarkAndFooter(p2, 2);

  return pdfDoc.save();
}
