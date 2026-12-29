import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../server';
import { getCanonicalBook, SERVER_CATALOG } from '../server/catalog';
import { getServerConfig } from '../server/config';
import {
  buildDailyReport,
  parseLubumbashiTimestamp,
  splitSmsIntoParts,
} from '../server/dailyReport';
import {
  buildClientSmsPayload,
  isAlreadyDispatchedStatus,
  maskPhoneForLogs,
  sanitizeResponsePreview,
  validateClientSmsPayload,
} from '../server/macrodroidClient';
import {
  createDownloadTicket,
  generatePersonalizedPdf,
  hasPrivatePdf,
  resolvePrivateBookPath,
  verifyDownloadTicket,
} from '../server/pdfGenerator';
import { reconcileConfirmation } from '../server/reconciliation';
import {
  normalizeName,
  normalizeTransactionRef,
  parseMobileMoneySms,
  parsePositiveNumber,
  verifySmsSender,
} from '../server/smsParser';
import { KoeurDurableStore, type MirroredOrder } from '../server/store';
import { BOOKS } from '../src/data/books';
import { convertCdfToUsd, formatMoney } from '../src/utils/crypto';

const TEST_SECRET = 'test-macrodroid-secret-243';
const BASE_TIME_MS = new Date('2026-12-26T14:00:00.000Z').getTime(); // 16:00 Africa/Lubumbashi

function makeOrder(overrides: Partial<MirroredOrder> = {}): MirroredOrder {
  return {
    id: 'LK-TEST-1',
    userId: 'user-1',
    userEmail: 'client@example.cd',
    userName: 'JEAN MBUYI',
    currency: 'CDF',
    subtotal: 28500,
    creditApplied: 0,
    amountDue: 28500,
    payerPhone: '0991234567',
    status: 'pending_payment',
    expiresAtMs: BASE_TIME_MS + 20 * 60 * 1000,
    items: [
      {
        bookId: 'fleuve-memoire',
        title: 'Le Fleuve et la Memoire',
        unitPrice: 28500,
      },
    ],
    createdAtIso: '2026-12-26T14:00:00.000Z',
    ...overrides,
  };
}

function postJson(
  port: number,
  urlPath: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode || 0,
              data: JSON.parse(chunks || '{}') as Record<string, unknown>,
            });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getResponse(
  port: number,
  urlPath: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function getStatus(port: number, urlPath: string): Promise<number> {
  return getResponse(port, urlPath).then((r) => r.status);
}

describe('Librairie Koeur — Suite de verification complete (24 scenarios)', () => {
  let tmpDir: string;
  let storePath: string;
  let server: http.Server;
  let port: number;
  let prevSecret: string | undefined;

  before(async () => {
    prevSecret = process.env.MACRODROID_WEBHOOK_SECRET;
    process.env.MACRODROID_WEBHOOK_SECRET = TEST_SECRET;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koeur-test-'));
    storePath = path.join(tmpDir, 'koeur_store.json');

    const store = new KoeurDurableStore(storePath);
    const app = createApp(store);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  after(async () => {
    if (prevSecret === undefined) {
      delete process.env.MACRODROID_WEBHOOK_SECRET;
    } else {
      process.env.MACRODROID_WEBHOOK_SECRET = prevSecret;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. CDF CI valide : parsing et rapprochement deterministe', () => {
    const rawSms =
      'Trans. ID: CI261226.1405.A12345. Vous avez recu 28500 CDF de 0991234567 JEAN MBUYI.';
    const parsed = parseMobileMoneySms(rawSms);
    assert.equal(parsed.formatDetected, 'CI');
    assert.equal(parsed.currency, 'CDF');
    assert.equal(parsed.amountReceived, 28500);
    assert.equal(parsed.payerPhone, '0991234567');
    assert.equal(parsed.payerName, 'JEAN MBUYI');
    assert.equal(parsed.isMalformed, false);

    const decision = reconcileConfirmation(
      {
        transactionRef: parsed.transactionRef!,
        currency: 'CDF',
        amountReceived: parsed.amountReceived!,
        payerName: parsed.payerName,
        payerPhone: parsed.payerPhone,
        receivedAtMs: BASE_TIME_MS + 5 * 60 * 1000,
        rawSms,
        isMalformed: parsed.isMalformed,
        parseIssues: parsed.parseIssues,
        senderVerified: verifySmsSender('436', ['436']).status,
        isDuplicate: false,
      },
      [makeOrder()],
    );
    assert.equal(decision.status, 'matched');
    assert.equal(decision.paymentValidated, true);
    assert.equal(decision.matchedOrderId, 'LK-TEST-1');
  });

  it('2. USD PP valide (sans numero de telephone) : parsing et rapprochement exact', () => {
    const rawSms =
      'Ref PP261226.1410.B98765 Vous avez recu 15.00 USD de Marie Kabila. Nouveau solde.';
    const parsed = parseMobileMoneySms(rawSms);
    assert.equal(parsed.formatDetected, 'PP');
    assert.equal(parsed.currency, 'USD');
    assert.equal(parsed.amountReceived, 15);
    assert.equal(parsed.payerPhone, null);
    assert.equal(parsed.payerName, 'MARIE KABILA');
    assert.equal(parsed.isMalformed, false);

    const usdOrder = makeOrder({
      id: 'LK-USD-1',
      currency: 'USD',
      subtotal: 15,
      amountDue: 15,
      payerName: 'MARIE KABILA',
      payerPhone: '0812345678',
    });

    const decision = reconcileConfirmation(
      {
        transactionRef: parsed.transactionRef!,
        currency: 'USD',
        amountReceived: parsed.amountReceived!,
        payerName: parsed.payerName,
        payerPhone: parsed.payerPhone,
        receivedAtMs: BASE_TIME_MS + 3 * 60 * 1000,
        rawSms,
        isMalformed: parsed.isMalformed,
        parseIssues: parsed.parseIssues,
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [usdOrder],
    );
    assert.equal(decision.status, 'matched');
    assert.equal(decision.paymentValidated, true);
    assert.equal(decision.matchedOrderId, 'LK-USD-1');
  });

  it('3. Format SMS non reconnu : classe mal forme et rejete', () => {
    const parsed = parseMobileMoneySms('Bonjour, merci pour votre message!');
    assert.equal(parsed.isMalformed, true);
    assert.equal(parsed.transactionRef, null);
    assert.equal(parsed.currency, null);
    assert.equal(parsed.amountReceived, null);
  });

  it('4. Reference de transaction dupliquee : statut duplicate bloque', () => {
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_DUP',
        currency: 'CDF',
        amountReceived: 28500,
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        receivedAtMs: BASE_TIME_MS + 60_000,
        rawSms: 'CI261226_DUP 28500 CDF de 0991234567 JEAN MBUYI',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: true,
      },
      [makeOrder()],
    );
    assert.equal(decision.status, 'duplicate');
    assert.equal(decision.paymentValidated, false);
  });

  it('5. Aucune commande correspondante : classe unmatched quand aucune commande active', () => {
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_NONE',
        currency: 'CDF',
        amountReceived: 10000,
        payerName: 'INCONNU TOTAL',
        payerPhone: '0890000001',
        receivedAtMs: BASE_TIME_MS,
        rawSms: 'Trans ID CI261226_NONE recu 10000 CDF de 0890000001 INCONNU TOTAL',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [],
    );
    assert.equal(decision.status, 'unmatched');
    assert.equal(decision.paymentValidated, false);
  });

  it('6. Transfert personnel : classe unexpected et jamais valide comme vente', () => {
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_PERSO',
        currency: 'CDF',
        amountReceived: 50000,
        payerName: 'TANTE ESTHER',
        payerPhone: '0821112233',
        receivedAtMs: BASE_TIME_MS,
        rawSms: 'CI261226_PERSO 50000 CDF de 0821112233 TANTE ESTHER pour famille et loyer',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [makeOrder()],
    );
    assert.equal(decision.status, 'unexpected');
    assert.equal(decision.paymentValidated, false);
  });

  it('7. Commande expiree (> 20 min) : paiement tardif jamais auto-valide', () => {
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_LATE',
        currency: 'CDF',
        amountReceived: 28500,
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        receivedAtMs: BASE_TIME_MS + 25 * 60 * 1000, // 25 min > 20 min
        rawSms: 'CI261226_LATE 28500 CDF de 0991234567 JEAN MBUYI',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [makeOrder()],
    );
    assert.equal(decision.status, 'manual_review');
    assert.equal(decision.paymentValidated, false);
    assert.match(decision.reason, /expir/i);
  });

  it('8. Devises croisees (Situation A USD->CDF et Situation B CDF->USD) : aucune conversion automatique', () => {
    // Situation A: requested USD, received CDF
    const usdOrder = makeOrder({
      id: 'LK-XA',
      currency: 'USD',
      subtotal: 10,
      amountDue: 10,
      payerName: 'PAUL TSHIBANGU',
      payerPhone: '0971112233',
    });
    const resA = reconcileConfirmation(
      {
        transactionRef: 'CI261226_XA',
        currency: 'CDF',
        amountReceived: 28500,
        payerName: 'PAUL TSHIBANGU',
        payerPhone: '0971112233',
        receivedAtMs: BASE_TIME_MS + 60_000,
        rawSms: 'CI261226_XA 28500 CDF de 0971112233 PAUL TSHIBANGU',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [usdOrder],
    );
    assert.equal(resA.status, 'manual_review');
    assert.equal(resA.crossCurrency, true);
    assert.equal(resA.paymentValidated, false);
    assert.match(resA.reason, /Situation A/i);

    // Situation B: requested CDF, received USD
    const cdfOrder = makeOrder({
      id: 'LK-XB',
      currency: 'CDF',
      subtotal: 28500,
      amountDue: 28500,
      payerName: 'ALINE MBALA',
      payerPhone: '0851112233',
    });
    const resB = reconcileConfirmation(
      {
        transactionRef: 'PP261226_XB',
        currency: 'USD',
        amountReceived: 10,
        payerName: 'ALINE MBALA',
        payerPhone: null,
        receivedAtMs: BASE_TIME_MS + 60_000,
        rawSms: 'PP261226_XB 10 USD de ALINE MBALA',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [cdfOrder],
    );
    assert.equal(resB.status, 'manual_review');
    assert.equal(resB.crossCurrency, true);
    assert.equal(resB.paymentValidated, false);
    assert.match(resB.reason, /Situation B/i);
  });

  it('9. Normalisation majuscules : "Jean Mbuyi" -> "JEAN MBUYI"', () => {
    assert.equal(normalizeName('  Jean   Mbuyi  '), 'JEAN MBUYI');
    assert.equal(normalizeName('Élodie N’Goma'), "ELODIE N'GOMA");
  });

  it('10. Ambiguite (2 commandes en attente pour meme payeur) : manual_review', () => {
    const o1 = makeOrder({ id: 'LK-AMB-1', payerPhone: '0991234567' });
    const o2 = makeOrder({ id: 'LK-AMB-2', payerPhone: '0991234567' });
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_AMB',
        currency: 'CDF',
        amountReceived: 28500,
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        receivedAtMs: BASE_TIME_MS + 60_000,
        rawSms: 'CI261226_AMB 28500 CDF de 0991234567 JEAN MBUYI',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [o1, o2],
    );
    assert.equal(decision.status, 'manual_review');
    assert.equal(decision.paymentValidated, false);
    assert.deepEqual(decision.candidateOrderIds, ['LK-AMB-1', 'LK-AMB-2']);
  });

  it('11. Montant invalide ou nul : rejete en HTTP 400 et dans le moteur', async () => {
    const decision = reconcileConfirmation(
      {
        transactionRef: 'CI261226_ZERO',
        currency: 'CDF',
        amountReceived: 0,
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        receivedAtMs: BASE_TIME_MS,
        rawSms: 'CI261226_ZERO 0 CDF de 0991234567 JEAN MBUYI',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: false,
      },
      [makeOrder()],
    );
    assert.equal(decision.status, 'rejected');

    const res = await postJson(
      port,
      '/api/macrodroid/confirm',
      {
        payerName: 'Jean Mbuyi',
        payerPhone: '0991234567',
        amountReceived: -500,
        currency: 'CDF',
        transactionRef: 'CI261226_NEG',
        rawSms: 'Trans ID CI261226_NEG -500 CDF de 0991234567 Jean Mbuyi',
      },
      { 'x-macrodroid-secret': TEST_SECRET },
    );
    assert.equal(res.status, 400);
    assert.equal(res.data.paymentValidated, false);
  });

  it('12. Secret x-macrodroid-secret absent (401) ou errone (403)', async () => {
    const payload = {
      payerName: 'Jean Mbuyi',
      payerPhone: '0991234567',
      amountReceived: 28500,
      currency: 'CDF',
      transactionRef: 'CI261226_AUTH',
      rawSms: 'Trans ID CI261226_AUTH 28500 CDF de 0991234567 Jean Mbuyi',
    };
    const missing = await postJson(port, '/api/macrodroid/confirm', payload);
    assert.equal(missing.status, 401);

    const wrong = await postJson(port, '/api/macrodroid/confirm', payload, {
      'x-macrodroid-secret': 'mauvais-secret',
    });
    assert.equal(wrong.status, 403);
  });

  it('13. SMS mal forme : 202 accepte pour revue avec reconciliationStatus=rejected et paymentValidated=false', async () => {
    const res = await postJson(
      port,
      '/api/macrodroid/confirm',
      {
        payerName: 'Jean Mbuyi',
        payerPhone: '0991234567',
        amountReceived: 28500,
        currency: 'CDF',
        transactionRef: 'CI261226_BADSMS',
        rawSms: 'texte illisible sans montant ni reference',
      },
      { 'x-macrodroid-secret': TEST_SECRET },
    );
    assert.equal(res.status, 202);
    assert.equal(res.data.paymentValidated, false);
    assert.equal(res.data.reconciliationStatus, 'rejected');
    assert.equal(res.data.senderVerified, 'missing_sender');
  });

  it('14 & 15. Persistance apres redemarrage et blocage anti-doublon durable', () => {
    const restartStorePath = path.join(tmpDir, 'restart_store.json');
    const store1 = new KoeurDurableStore(restartStorePath);
    store1.addConfirmation(
      {
        id: 'cnf_restart_1',
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        amountReceived: 28500,
        currency: 'CDF',
        transactionRef: 'CI261226_PERSIST',
        receivedAt: '2026-12-26T14:00:00.000Z',
        rawSms: 'CI261226_PERSIST 28500 CDF de 0991234567 JEAN MBUYI',
        senderNumber: '436',
        senderVerified: 'verified',
        formatDetected: 'CI',
        reconciliationStatus: 'matched',
        matchedOrderId: 'LK-TEST-1',
        candidateOrderIds: ['LK-TEST-1'],
        decisionReason: 'OK',
        paymentValidated: true,
        acknowledged: true,
        ingestedAt: '2026-12-26T14:00:01.000Z',
      },
      true,
    );

    // Simulate process restart by instantiating a brand new store pointing to same file
    const store2 = new KoeurDurableStore(restartStorePath);
    assert.equal(store2.hasTransactionRef('CI261226_PERSIST'), true);
    assert.equal(store2.getAllConfirmations().length, 1);

    // Second submission with same ref must be rejected as duplicate (no double validation)
    const dupCheck = reconcileConfirmation(
      {
        transactionRef: 'CI261226_PERSIST',
        currency: 'CDF',
        amountReceived: 28500,
        payerName: 'JEAN MBUYI',
        payerPhone: '0991234567',
        receivedAtMs: BASE_TIME_MS + 10_000,
        rawSms: 'CI261226_PERSIST 28500 CDF de 0991234567 JEAN MBUYI',
        isMalformed: false,
        parseIssues: [],
        senderVerified: 'verified',
        isDuplicate: store2.hasTransactionRef('CI261226_PERSIST'),
      },
      [makeOrder()],
    );
    assert.equal(dupCheck.status, 'duplicate');
    assert.equal(dupCheck.paymentValidated, false);
  });

  it('16, 17, 18 & 19. Rapport quotidien 18h Lubumbashi : contrat, CDF avant USD, 2 admins, exclusion des transferts inattendus, decoupage SMS sans perte', () => {
    const adminPhones = ['0990000001', '0810000002'];
    const report = buildDailyReport({
      reportDate: '2026-12-26',
      adminPhones,
      smsMaxChars: 240,
      orders: [
        makeOrder({
          id: 'LK-PAID-CDF',
          currency: 'CDF',
          amountDue: 28500,
          status: 'confirmed',
          surplusAmount: 1500,
          surplusChoice: 'credit',
          items: [{ bookId: 'b1', title: 'Le Fleuve et la Memoire', unitPrice: 28500 }],
        }),
        makeOrder({
          id: 'LK-PAID-USD',
          currency: 'USD',
          amountDue: 15,
          status: 'confirmed',
          refundStatus: 'completed',
          netRefundAmount: 2,
          items: [{ bookId: 'b2', title: 'Nuits de Gombe', unitPrice: 15 }],
        }),
      ],
      confirmations: [
        {
          id: 'c1',
          payerName: 'JEAN MBUYI',
          payerPhone: '0991234567',
          amountReceived: 30000,
          currency: 'CDF',
          transactionRef: 'CI261226_01',
          receivedAt: '2026-12-26T10:00:00.000Z',
          rawSms: 'CI261226_01 30000 CDF',
          senderNumber: '436',
          senderVerified: 'verified',
          formatDetected: 'CI',
          reconciliationStatus: 'matched',
          matchedOrderId: 'LK-PAID-CDF',
          candidateOrderIds: ['LK-PAID-CDF'],
          decisionReason: 'Valide',
          paymentValidated: true,
          acknowledged: true,
          ingestedAt: '2026-12-26T10:00:01.000Z',
        },
        {
          id: 'c2',
          payerName: 'MARIE KABILA',
          payerPhone: null,
          amountReceived: 15,
          currency: 'USD',
          transactionRef: 'PP261226_02',
          receivedAt: '2026-12-26T11:00:00.000Z',
          rawSms: 'PP261226_02 15 USD',
          senderNumber: '436',
          senderVerified: 'verified',
          formatDetected: 'PP',
          reconciliationStatus: 'matched',
          matchedOrderId: 'LK-PAID-USD',
          candidateOrderIds: ['LK-PAID-USD'],
          decisionReason: 'Valide',
          paymentValidated: true,
          acknowledged: true,
          ingestedAt: '2026-12-26T11:00:01.000Z',
        },
        {
          id: 'c3_perso',
          payerName: 'TANTE ESTHER',
          payerPhone: '0821112233',
          amountReceived: 99000,
          currency: 'CDF',
          transactionRef: 'CI261226_PERSO',
          receivedAt: '2026-12-26T12:00:00.000Z',
          rawSms: 'CI261226_PERSO 99000 CDF famille',
          senderNumber: '436',
          senderVerified: 'verified',
          formatDetected: 'CI',
          reconciliationStatus: 'unexpected',
          matchedOrderId: null,
          candidateOrderIds: [],
          decisionReason: 'Transfert personnel',
          paymentValidated: false,
          acknowledged: true,
          ingestedAt: '2026-12-26T12:00:01.000Z',
        },
      ],
    });

    // 16. Official webhook contract
    assert.equal(report.event, 'librairie_koeur_rapport');

    // 17. Totals exclude unexpected personal transfer (99000 CDF)
    assert.equal(report.metrics.totalCdfReceived, 30000);
    assert.equal(report.metrics.totalUsdReceived, 15);
    assert.equal(report.metrics.unexpectedCount, 1);
    assert.equal(report.metrics.cdfPayers.length, 1);
    assert.equal(report.metrics.usdPayers.length, 1);
    assert.equal(report.metrics.totalBooksSold, 2);
    assert.equal(report.metrics.creditsGrantedCdf, 1500);
    assert.equal(report.metrics.refundsCompletedUsd, 2);

    // CDF strictly precedes USD in smsText
    const idxCdf = report.smsText.indexOf('B. PAYEURS CDF');
    const idxUsd = report.smsText.indexOf('C. PAYEURS USD');
    assert.ok(idxCdf > 0 && idxUsd > idxCdf, 'CDF doit apparaitre avant USD dans le rapport');

    // 18. Both admin phones included
    assert.deepEqual(report.adminPhones, adminPhones);

    // 19. SMS parts preserve full text without losing content
    assert.ok(report.smsParts.length > 1, 'Le rapport doit etre decoupe en plusieurs SMS');
    assert.match(report.smsParts[0], /^\[1\/\d+\]\s/);
    const joinedWithoutPrefix = report.smsParts
      .map((p) => p.replace(/^\[\d+\/\d+\]\s/, ''))
      .join('\n');
    assert.equal(joinedWithoutPrefix, report.smsText);

    // Check splitSmsIntoParts short message passthrough
    assert.deepEqual(splitSmsIntoParts('Court SMS', 480), ['Court SMS']);
  });

  it('20. DOWNLOAD_TOKEN_SECRET reste stable depuis process.env et invalide si modifie', () => {
    const prev = process.env.DOWNLOAD_TOKEN_SECRET;
    try {
      process.env.DOWNLOAD_TOKEN_SECRET = 'secret-test-stable-pdf-243';
      assert.equal(getServerConfig().downloadTokenSecretConfigured, true);

      const ticket = createDownloadTicket({
        uid: 'u1',
        orderId: 'LK-1',
        bookId: 'b1',
        title: 'Test Livre',
        author: 'Auteur',
        publisher: 'Librairie Koeur',
        year: 2026,
        synopsis: '',
        excerpt: '',
        customerName: 'JEAN MBUYI',
        customerEmail: 'jean@example.cd',
      });

      // Same secret validates cleanly
      const verified = verifyDownloadTicket(ticket);
      assert.ok(verified);
      assert.equal(verified?.orderId, 'LK-1');

      // Different secret rejects ticket
      process.env.DOWNLOAD_TOKEN_SECRET = 'secret-different-after-rotation';
      assert.equal(verifyDownloadTicket(ticket), null);
    } finally {
      if (prev === undefined) delete process.env.DOWNLOAD_TOKEN_SECRET;
      else process.env.DOWNLOAD_TOKEN_SECRET = prev;
    }
  });

  it('21. Fonctionnement temporaire avec 1 seul ADMIN_PHONE_1 et deduplication', () => {
    const prev1 = process.env.ADMIN_PHONE_1;
    const prev2 = process.env.ADMIN_PHONE_2;
    try {
      process.env.ADMIN_PHONE_1 = '0990000001';
      delete process.env.ADMIN_PHONE_2;

      const cfgOne = getServerConfig();
      assert.deepEqual(cfgOne.adminPhones, ['0990000001']);

      const reportOne = buildDailyReport({
        reportDate: '2026-12-27',
        adminPhones: cfgOne.adminPhones,
        orders: [],
        confirmations: [],
      });
      assert.deepEqual(reportOne.adminPhones, ['0990000001']);

      // Deduplicate if ADMIN_PHONE_2 equals ADMIN_PHONE_1
      process.env.ADMIN_PHONE_2 = '0990000001';
      assert.deepEqual(getServerConfig().adminPhones, ['0990000001']);
    } finally {
      if (prev1 === undefined) delete process.env.ADMIN_PHONE_1;
      else process.env.ADMIN_PHONE_1 = prev1;
      if (prev2 === undefined) delete process.env.ADMIN_PHONE_2;
      else process.env.ADMIN_PHONE_2 = prev2;
    }
  });

  it('22. Protection du PDF prive : allowlist stricte et blocage du path traversal', () => {
    assert.equal(hasPrivatePdf('comment-prier'), true);
    assert.equal(resolvePrivateBookPath('../server.ts'), null);
    assert.equal(resolvePrivateBookPath('comment-prier.pdf'), null);
    assert.equal(resolvePrivateBookPath('..\\package.json'), null);
    assert.equal(resolvePrivateBookPath('inconnu'), null);
  });

  it('23. Blocage HTTP 404 direct sur /private_books et /assets/aistudio', async () => {
    const s1 = await getStatus(port, '/private_books/comment-prier.pdf');
    const s2 = await getStatus(port, '/assets/aistudio/Comment_prier__dff46ee3.pdf');
    const s3 = await getStatus(port, '/api/downloads/pdf?ticket=invalide.ticket');
    assert.equal(s1, 404);
    assert.equal(s2, 404);
    assert.equal(s3, 403);
  });

  it('24. Generation nominative du vrai PDF Comment prier (130 pages = 1 certificat + 129 pages)', async () => {
    const bytes = await generatePersonalizedPdf({
      uid: 'test-reader',
      orderId: 'LK-VERIFY-PDF',
      bookId: 'comment-prier',
      title: 'Comment prier',
      author: 'Dag Heward-Mills',
      publisher: 'Parchment House',
      year: 2013,
      synopsis: '',
      excerpt: '',
      customerName: 'LECTEUR TEST',
      customerEmail: 'lecteur@exemple.cd',
      exp: Date.now() + 60_000,
    });
    assert.ok(bytes.byteLength > 500_000, 'Le PDF genere doit contenir le livre complet');
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 130);
    assert.match(doc.getTitle() || '', /Comment prier/);
  });

  it('25. En-tetes HTTP de securite presents sans X-Frame-Options ni X-Powered-By', async () => {
    const res = await getResponse(port, '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
    assert.equal(res.headers['x-frame-options'], undefined);
    assert.equal(res.headers['x-powered-by'], undefined);
  });

  it('26. Routes privees protegees (401 sans jeton Firebase Auth)', async () => {
    const adminStatus = await getStatus(port, '/api/admin/integration-status');
    assert.equal(adminStatus, 401);

    const ackRes = await postJson(port, '/api/admin/ack-confirmation', {
      confirmationId: 'cnf_fake',
    });
    assert.equal(ackRes.status, 401);

    const ticketRes = await postJson(port, '/api/downloads/ticket', {
      orderId: 'LK-FAKE',
      bookId: 'comment-prier',
    });
    assert.equal(ticketRes.status, 401);

    const smsRes = await postJson(port, '/api/macrodroid/dispatch-client-sms', {
      eventType: 'payment_instructions_sms',
      orderId: 'LK-FAKE',
      recipientPhone: '0991234567',
      currency: 'CDF',
      amountDue: 1000,
    });
    assert.equal(smsRes.status, 401);
  });

  it('27. Catalogue officiel unique : exactement 1 livre (Comment prier) a 1 000 FC', () => {
    assert.equal(BOOKS.length, 1);
    assert.equal(BOOKS[0].id, 'comment-prier');
    assert.equal(BOOKS[0].title, 'Comment prier');
    assert.equal(BOOKS[0].author, 'Dag Heward-Mills');
    assert.equal(BOOKS[0].priceCdf, 1000);
    assert.equal(Object.keys(SERVER_CATALOG).length, 1);
    assert.equal(SERVER_CATALOG['comment-prier'].priceCdf, 1000);
    assert.equal(getCanonicalBook('fleuve-memoire'), null);
    assert.equal(convertCdfToUsd(1000, 2850), 0.35);
    assert.equal(formatMoney(BOOKS[0].priceCdf, 'CDF'), '1 000 FC');
  });

  it('28. Payload MacroDroid SMS clients : cles exactes phone (string zero initial) et smsText (UTF-8)', () => {
    const built = buildClientSmsPayload({
      phone: '0976774487',
      smsText: 'Librairie Kœur — Commande LK-TEST-99. Montant exact : 1 000 FC. Envoyez sous 20 min.',
      eventType: 'payment_instructions_sms',
      macroId: 'librairie-koeur-events-v1',
      orderId: 'LK-TEST-99',
      jobId: 'job_test_99',
    });

    assert.equal(typeof built.phone, 'string');
    assert.equal(built.phone, '0976774487');
    assert.equal(built.phone.startsWith('0'), true);
    assert.equal(typeof built.smsText, 'string');
    assert.ok(built.smsText.includes('Librairie Kœur'));
    assert.equal('recipientPhone' in built, false);
    assert.equal('message' in built, false);
    assert.equal(validateClientSmsPayload(built).ok, true);

    assert.equal(validateClientSmsPayload({ phone: 976774487, smsText: 'Message valide' }).ok, false);
    assert.equal(validateClientSmsPayload({ phone: '9767744870', smsText: 'Message valide' }).ok, false);
    assert.equal(validateClientSmsPayload({ phone: '0976774487', smsText: '' }).ok, false);

    assert.equal(maskPhoneForLogs('0976774487'), '09******87');
    assert.equal(
      sanitizeResponsePreview('OK https://trigger.macrodroid.com/0d946bf1-ec0c-4cbb-9d94-c78d5945ce35/librairie_koeur_sms'),
      'OK [webhook-url]',
    );
  });

  it('29. Deduplication & reprise SMS : bloque uniquement les jobs deja transmis/confirmes', () => {
    assert.equal(isAlreadyDispatchedStatus('queued'), false);
    assert.equal(isAlreadyDispatchedStatus('failed'), false);
    assert.equal(isAlreadyDispatchedStatus('webhook_dispatched'), true);
    assert.equal(isAlreadyDispatchedStatus('macrodroid_received'), true);
    assert.equal(isAlreadyDispatchedStatus('sms_sent'), true);
    assert.equal(isAlreadyDispatchedStatus('sent'), true);
  });

  it('30. Callback /api/macrodroid/sms-status : authentification et transitions de statut reelles', async () => {
    // Seed a dispatched job into the same durable store via a dedicated app instance
    const cbStorePath = path.join(tmpDir, 'cb_store.json');
    const cbStore = new KoeurDurableStore(cbStorePath);
    cbStore.addOutboundJob({
      id: 'job_cb_1',
      target: 'clients',
      eventType: 'payment_instructions_sms',
      orderId: 'LK-CB-1',
      idempotencyKey: 'payment_instructions_sms:LK-CB-1',
      recipientPhones: ['0976774487'],
      payload: buildClientSmsPayload({
        phone: '0976774487',
        smsText: 'Librairie Kœur — Test callback',
        eventType: 'payment_instructions_sms',
        macroId: 'librairie-koeur-events-v1',
        orderId: 'LK-CB-1',
        jobId: 'job_cb_1',
      }),
      status: 'webhook_dispatched',
      attempts: 1,
      diagnostics: {
        maskedPhone: '09******87',
        hasPhone: true,
        hasSmsText: true,
        smsTextLength: 32,
        idempotencyKey: 'payment_instructions_sms:LK-CB-1',
        orderId: 'LK-CB-1',
        httpStatus: 200,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const cbApp = createApp(cbStore);
    let cbServer!: http.Server;
    let cbPort = 0;
    await new Promise<void>((resolve) => {
      cbServer = cbApp.listen(0, '127.0.0.1', () => {
        const addr = cbServer.address();
        cbPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const noSecret = await postJson(cbPort, '/api/macrodroid/sms-status', {
        jobId: 'job_cb_1',
        status: 'sms_sent',
      });
      assert.equal(noSecret.status, 401);

      const wrongSecret = await postJson(
        cbPort,
        '/api/macrodroid/sms-status',
        { jobId: 'job_cb_1', status: 'sms_sent' },
        { 'x-macrodroid-secret': 'wrong-secret' },
      );
      assert.equal(wrongSecret.status, 403);

      const recv = await postJson(
        cbPort,
        '/api/macrodroid/sms-status',
        { jobId: 'job_cb_1', status: 'macrodroid_received' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(recv.status, 200);
      assert.equal(recv.data.status, 'macrodroid_received');

      const sent = await postJson(
        cbPort,
        '/api/macrodroid/sms-status',
        { jobId: 'job_cb_1', status: 'sms_sent' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(sent.status, 200);
      assert.equal(sent.data.status, 'sms_sent');

      // Cannot downgrade sms_sent back to macrodroid_received
      const downgrade = await postJson(
        cbPort,
        '/api/macrodroid/sms-status',
        { jobId: 'job_cb_1', status: 'macrodroid_received' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(downgrade.status, 200);
      assert.equal(downgrade.data.status, 'sms_sent');
    } finally {
      await new Promise<void>((resolve) => cbServer.close(() => resolve()));
    }
  });

  it('31. Simulation de reception rawBody UTF-8 par un webhook MacroDroid local', async () => {
    let capturedRawBody = '';
    let capturedContentType = '';
    const receiver = http.createServer((req, res) => {
      capturedContentType = String(req.headers['content-type'] || '');
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        capturedRawBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('OK');
      });
    });
    let rxPort = 0;
    await new Promise<void>((resolve) => {
      receiver.listen(0, '127.0.0.1', () => {
        const addr = receiver.address();
        rxPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const payload = buildClientSmsPayload({
        phone: '0976774487',
        smsText: 'Librairie Kœur — Commande LK-SIM-1. Montant exact : 1 000 FC. Payez au 0962159170.',
        eventType: 'payment_instructions_sms',
        macroId: 'librairie-koeur-events-v1',
        orderId: 'LK-SIM-1',
        jobId: 'job_sim_1',
      });
      const resp = await fetch(`http://127.0.0.1:${rxPort}/librairie_koeur_sms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
      });
      assert.equal(resp.status, 200);
      assert.match(capturedContentType, /application\/json.*utf-8/i);

      const parsed = JSON.parse(capturedRawBody) as Record<string, unknown>;
      assert.equal(typeof parsed.phone, 'string');
      assert.equal(parsed.phone, '0976774487');
      assert.equal(typeof parsed.smsText, 'string');
      assert.equal(
        parsed.smsText,
        'Librairie Kœur — Commande LK-SIM-1. Montant exact : 1 000 FC. Payez au 0962159170.',
      );
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });

  it('32. smsParser : separateurs de milliers, +243, reference sans ponctuation finale, date ignoree dans le nom', () => {
    assert.equal(parsePositiveNumber('28,500'), 28500);
    assert.equal(parsePositiveNumber('28.500'), 28500);
    assert.equal(parsePositiveNumber('1 000,50'), 1000.5);
    assert.equal(parsePositiveNumber('15.50'), 15.5);
    assert.equal(parsePositiveNumber('0'), null);
    assert.equal(parsePositiveNumber('-100'), null);

    assert.equal(normalizeTransactionRef('CI261229.1500.ABC.'), 'CI261229_1500_ABC');
    assert.equal(normalizeTransactionRef('CI261229.1500.ABC'), 'CI261229_1500_ABC');

    const parsed = parseMobileMoneySms(
      'Trans ID: CI261229.1500.ABC. Vous avez recu 1 000,50 CDF de +243976774487 JEAN MBUYI le 29/12/2026.',
    );
    assert.equal(parsed.transactionRef, 'CI261229_1500_ABC');
    assert.equal(parsed.currency, 'CDF');
    assert.equal(parsed.amountReceived, 1000.5);
    assert.equal(parsed.payerPhone, '0976774487');
    assert.equal(parsed.payerName, 'JEAN MBUYI');
    assert.equal(parsed.isMalformed, false);
  });

  it('33. parseLubumbashiTimestamp : horodatage naif interprete en Africa/Lubumbashi (+02:00)', () => {
    const naive = parseLubumbashiTimestamp('2026-12-29T15:00:00');
    assert.equal(naive.valid, true);
    assert.equal(naive.assumedTimezone, true);
    assert.equal(naive.iso, '2026-12-29T13:00:00.000Z');

    const explicitUtc = parseLubumbashiTimestamp('2026-12-29T15:00:00Z');
    assert.equal(explicitUtc.valid, true);
    assert.equal(explicitUtc.assumedTimezone, false);
    assert.equal(explicitUtc.iso, '2026-12-29T15:00:00.000Z');
  });

  it('34. /api/macrodroid/confirm : bloque {lv=...}, JSON mal forme, gere 28,500 et anti-doublon avec point final', async () => {
    const unresolved = await postJson(
      port,
      '/api/macrodroid/confirm',
      {
        payerName: 'Test',
        payerPhone: '0976774487',
        amountReceived: '1000',
        currency: 'CDF',
        transactionRef: '{lv=lk_transactionRef}',
        rawSms: 'Trans ID CI123456 recu 1000 CDF',
      },
      { 'x-macrodroid-secret': TEST_SECRET },
    );
    assert.equal(unresolved.status, 400);
    assert.equal(unresolved.data.paymentValidated, false);

    // Malformed JSON body must return clean HTTP 400 JSON
    const badJsonStatus = await new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/macrodroid/confirm',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-macrodroid-secret': TEST_SECRET,
            },
          },
          (res) => {
            let buf = '';
            res.on('data', (c) => (buf += c));
            res.on('end', () =>
              resolve({ status: res.statusCode || 0, body: JSON.parse(buf) as Record<string, unknown> }),
            );
          },
        );
        req.on('error', reject);
        req.write('{"rawSms": "ligne 1\nligne 2"}');
        req.end();
      },
    );
    assert.equal(badJsonStatus.status, 400);
    assert.equal(badJsonStatus.body.paymentValidated, false);

    // Accept "28,500" with trailing dot on ref; must normalize & never auto-claim validated payment in HTTP 202
    const first = await postJson(
      port,
      '/api/macrodroid/confirm',
      {
        payerName: 'Jean Mbuyi',
        payerPhone: '0976774487',
        senderNumber: '436',
        amountReceived: '28,500',
        currency: 'CDF',
        transactionRef: 'CI261229.1500.Z1.',
        receivedAt: '2026-12-29T15:00:00',
        rawSms: 'Trans. ID: CI261229.1500.Z1. Vous avez recu 28,500 CDF de 0976774487 JEAN MBUYI.',
      },
      { 'x-macrodroid-secret': TEST_SECRET },
    );
    assert.equal(first.status, 202);
    assert.equal(first.data.paymentValidated, false);
    assert.equal(first.data.transactionRef, 'CI261229_1500_Z1');
    assert.equal(first.data.receivedAtNormalized, '2026-12-29T13:00:00.000Z');
    assert.equal(first.data.receivedAtTimezoneAssumed, true);

    // Duplicate without trailing dot must be blocked with 409
    const dup = await postJson(
      port,
      '/api/macrodroid/confirm',
      {
        payerName: 'Jean Mbuyi',
        payerPhone: '0976774487',
        senderNumber: '436',
        amountReceived: '28500',
        currency: 'CDF',
        transactionRef: 'CI261229.1500.Z1',
        receivedAt: '2026-12-29T15:00:00',
        rawSms: 'Trans. ID: CI261229.1500.Z1 Vous avez recu 28500 CDF de 0976774487 JEAN MBUYI.',
      },
      { 'x-macrodroid-secret': TEST_SECRET },
    );
    assert.equal(dup.status, 409);
    assert.equal(dup.data.status, 'duplicate');
    assert.equal(dup.data.paymentValidated, false);
  });

  it('35. Callback /api/macrodroid/report-status : auth, transitions et mise a jour du rapport', async () => {
    const rptStorePath = path.join(tmpDir, 'rpt_store.json');
    const rptStore = new KoeurDurableStore(rptStorePath);
    const built = buildDailyReport({
      reportDate: '2026-12-29',
      adminPhones: ['0990000001'],
      orders: [],
      confirmations: [],
    });
    rptStore.addOutboundJob({
      id: 'rpt_cb_1',
      target: 'daily_report',
      eventType: 'librairie_koeur_rapport',
      recipientPhones: ['0990000001'],
      payload: {
        event: 'librairie_koeur_rapport',
        reportDate: '2026-12-29',
        adminPhones: ['0990000001'],
        smsText: built.smsText,
        smsParts: built.smsParts,
      },
      status: 'webhook_dispatched',
      attempts: 1,
      reportDate: '2026-12-29',
      smsPartsCount: built.smsParts.length,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    rptStore.saveDailyReport(
      {
        reportDate: '2026-12-29',
        totalOrders: 0,
        totalBooksSold: 0,
        salesCdf: 0,
        salesUsd: 0,
        receivedCdf: 0,
        receivedUsd: 0,
        smsText: built.smsText,
        smsParts: built.smsParts,
        adminPhones: ['0990000001'],
        dispatchStatus: 'webhook_dispatched',
        createdAt: new Date().toISOString(),
      },
      false,
    );

    const rptApp = createApp(rptStore);
    let rptServer!: http.Server;
    let rptPort = 0;
    await new Promise<void>((resolve) => {
      rptServer = rptApp.listen(0, '127.0.0.1', () => {
        const addr = rptServer.address();
        rptPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const noSecret = await postJson(rptPort, '/api/macrodroid/report-status', {
        jobId: 'rpt_cb_1',
        status: 'macrodroid_received',
      });
      assert.equal(noSecret.status, 401);

      const recv = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        { jobId: 'rpt_cb_1', status: 'macrodroid_received' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(recv.status, 200);
      assert.equal(recv.data.status, 'macrodroid_received');

      const sent = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        { reportDate: '2026-12-29', status: 'sms_sent' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(sent.status, 200);
      assert.equal(sent.data.status, 'sms_sent');

      // Anti-downgrade guard
      const downgrade = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        { jobId: 'rpt_cb_1', status: 'macrodroid_received' },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(downgrade.status, 200);
      assert.equal(downgrade.data.status, 'sms_sent');
      assert.equal(rptStore.hasReportBeenSent('2026-12-29'), true);
      assert.equal(rptStore.getDailyReports(1)[0].dispatchStatus, 'sms_sent');
    } finally {
      await new Promise<void>((resolve) => rptServer.close(() => resolve()));
    }
  });
});
