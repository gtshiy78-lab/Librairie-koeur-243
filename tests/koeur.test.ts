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
  aggregateDailyReportJobStatus,
  buildDailyReportSmsTasks,
  computeDailyReportBackoffMs,
  DAILY_REPORT_SMS_PAUSE_MS,
  dispatchDailyReportTasksSequentially,
  normalizeAdminPhonesList,
  validateDailyReportSmsPayload,
} from '../server/dailyReportDispatcher';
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
  let prevAdminPin: string | undefined;

  before(async () => {
    prevSecret = process.env.MACRODROID_WEBHOOK_SECRET;
    prevAdminPin = process.env.ADMIN_PIN;
    process.env.MACRODROID_WEBHOOK_SECRET = TEST_SECRET;
    process.env.ADMIN_PIN = '8426';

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
    if (prevAdminPin === undefined) {
      delete process.env.ADMIN_PIN;
    } else {
      process.env.ADMIN_PIN = prevAdminPin;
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

  it('35. Macro 2 callback /api/macrodroid/report-status : auth, coherence, idempotence et agregation complete', async () => {
    const rptStorePath = path.join(tmpDir, 'rpt_store_v2.json');
    const rptStore = new KoeurDurableStore(rptStorePath);
    const jobId = 'rpt_agg_1';
    const reportDate = '2026-12-29';
    const tasks = buildDailyReportSmsTasks({
      jobId,
      reportDate,
      adminPhones: ['0990000001', '0970000002'],
      recipientContentMap: {
        '0990000001': { smsParts: ['Admin1 partie A', 'Admin1 partie B'] },
        '0970000002': { smsParts: ['Admin2 partie A', 'Admin2 partie B', 'Admin2 partie C'] },
      },
    });
    assert.equal(tasks.length, 5);
    assert.equal(new Set(tasks.map((t) => t.messageId)).size, 5);

    rptStore.addOutboundJob({
      id: jobId,
      target: 'daily_report',
      eventType: 'librairie_koeur_rapport',
      recipientPhones: ['0990000001', '0970000002'],
      payload: { event: 'librairie_koeur_rapport', reportDate, smsText: 'Rapport test' },
      status: 'webhook_dispatched',
      attempts: 5,
      reportDate,
      smsPartsCount: 5,
      totalTasksCount: 5,
      dispatchedTasksCount: 5,
      sentTasksCount: 0,
      failedTasksCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    rptStore.addDailyReportTasks(tasks.map((t) => ({ ...t, status: 'webhook_dispatched' })));
    rptStore.saveDailyReport(
      {
        reportDate,
        jobId,
        totalOrders: 1,
        totalBooksSold: 1,
        salesCdf: 1000,
        salesUsd: 0,
        receivedCdf: 1000,
        receivedUsd: 0,
        smsText: 'Rapport test',
        smsParts: ['Rapport test'],
        adminPhones: ['0990000001', '0970000002'],
        dispatchStatus: 'webhook_dispatched',
        totalTasksCount: 5,
        sentTasksCount: 0,
        failedTasksCount: 0,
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
      const t0 = tasks[0];
      // 14. Missing / invalid secret
      const noSecret = await postJson(rptPort, '/api/macrodroid/report-status', {
        jobId,
        reportDate,
        messageId: t0.messageId,
        messageIndex: t0.messageIndex,
        totalMessages: t0.totalMessages,
        status: 'message_sent',
      });
      assert.equal(noSecret.status, 401);

      const badSecret = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: t0.messageId,
          messageIndex: t0.messageIndex,
          totalMessages: t0.totalMessages,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': 'mauvais-secret' },
      );
      assert.equal(badSecret.status, 403);

      // 9. Unknown messageId
      const unknownMsg = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: 'msg_inconnu_999',
          messageIndex: 1,
          totalMessages: 2,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(unknownMsg.status, 404);

      // 10. Wrong jobId
      const wrongJob = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId: 'rpt_autre_job',
          reportDate,
          messageId: t0.messageId,
          messageIndex: t0.messageIndex,
          totalMessages: t0.totalMessages,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(wrongJob.status, 400);

      // Inconsistent messageIndex / totalMessages
      const badIndex = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: t0.messageId,
          messageIndex: 2,
          totalMessages: 2,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(badIndex.status, 400);

      // 7. First valid callback -> report stays webhook_dispatched (NOT sms_sent!)
      const firstCb = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: t0.messageId,
          messageIndex: t0.messageIndex,
          totalMessages: t0.totalMessages,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(firstCb.status, 200);
      assert.equal(firstCb.data.status, 'message_sent');
      assert.equal(firstCb.data.reportStatus, 'webhook_dispatched');
      assert.equal(firstCb.data.sentTasksCount, 1);
      assert.equal(firstCb.data.totalTasksCount, 5);
      assert.equal(rptStore.hasReportBeenSent(reportDate), false);

      // 8. Duplicate callback -> idempotent, no double counting
      const dupCb = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: t0.messageId,
          messageIndex: t0.messageIndex,
          totalMessages: t0.totalMessages,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(dupCb.status, 200);
      assert.equal(dupCb.data.duplicate, true);
      assert.equal(dupCb.data.sentTasksCount, 1);

      // Cannot downgrade message_sent back to failed
      const downgrade = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: t0.messageId,
          messageIndex: t0.messageIndex,
          totalMessages: t0.totalMessages,
          status: 'failed',
          error: 'Signal tardif',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(downgrade.status, 200);
      assert.equal(downgrade.data.ignoredDowngrade, true);
      assert.equal(downgrade.data.status, 'message_sent');

      // 15. Confirm remaining tasks 1..3 -> still NOT sms_sent until 5/5!
      for (const task of tasks.slice(1, 4)) {
        const res = await postJson(
          rptPort,
          '/api/macrodroid/report-status',
          {
            jobId,
            reportDate,
            messageId: task.messageId,
            messageIndex: task.messageIndex,
            totalMessages: task.totalMessages,
            status: 'message_sent',
          },
          { 'x-macrodroid-secret': TEST_SECRET },
        );
        assert.equal(res.status, 200);
        assert.equal(res.data.reportStatus, 'webhook_dispatched');
      }
      assert.equal(rptStore.hasReportBeenSent(reportDate), false);

      // Final 5th confirmation -> report NOW transitions to sms_sent
      const lastTask = tasks[4];
      const finalCb = await postJson(
        rptPort,
        '/api/macrodroid/report-status',
        {
          jobId,
          reportDate,
          messageId: lastTask.messageId,
          messageIndex: lastTask.messageIndex,
          totalMessages: lastTask.totalMessages,
          status: 'message_sent',
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(finalCb.status, 200);
      assert.equal(finalCb.data.reportStatus, 'sms_sent');
      assert.equal(finalCb.data.sentTasksCount, 5);
      assert.equal(rptStore.hasReportBeenSent(reportDate), true);
      assert.equal(rptStore.getDailyReports(1)[0].dispatchStatus, 'sms_sent');
    } finally {
      await new Promise<void>((resolve) => rptServer.close(() => resolve()));
    }
  });

  it('36. Macro 2 decoupage : 1 SMS, multi-SMS sans couper les mots, <= 480 car. et sans emojis', () => {
    // 1. Single SMS report always gets [1/1] pagination
    const single = splitSmsIntoParts('Rapport court 1000 FC ref CI123456', 480, {
      alwaysPaginate: true,
    });
    assert.equal(single.length, 1);
    assert.match(single[0], /^\[1\/1\] /);
    assert.ok(single[0].length <= 480);

    // 2. Multi-SMS report stays strictly <= 480 after prefix, strips emojis, never splits words unnecessarily
    const longWords = Array.from(
      { length: 45 },
      (_, i) => `Transaction_${i + 1}: 15000 FC (CI261229.1500.REF${i + 1})`,
    ).join(' ');
    const multi = splitSmsIntoParts(`LIBRAIRIE KŒUR 📊 ${longWords}`, 480, {
      alwaysPaginate: true,
    });
    assert.ok(multi.length >= 2);
    assert.ok(multi.every((part) => part.length <= 480));
    assert.ok(multi.every((part) => !/📊/.test(part)));
    assert.ok(multi[0].includes('KOEUR'));
    multi.forEach((part, idx) => {
      assert.match(part, new RegExp(`^\\[${idx + 1}/${multi.length}\\] `));
    });
    // Ensure key refs weren't chopped mid-token
    const joined = multi.map((p) => p.replace(/^\[\d+\/\d+\]\s/, '')).join(' ');
    assert.ok(joined.includes('CI261229.1500.REF1'));
    assert.ok(joined.includes('CI261229.1500.REF45'));
  });

  it('37. Macro 2 deux admins sequences distinctes (1/2-2/2 et 1/3-3/3), zero initial, ordre et pause 2s', async () => {
    const seqStore = new KoeurDurableStore(path.join(tmpDir, 'rpt_seq_store.json'));
    const { validPhones, invalidPhones } = normalizeAdminPhonesList([
      '0976774487',
      '+243991234567',
      '0976774487',
    ]);
    assert.deepEqual(validPhones, ['0976774487', '0991234567']);
    assert.equal(invalidPhones.length, 0);

    const tasks = buildDailyReportSmsTasks({
      jobId: 'rpt_seq_1',
      reportDate: '2026-12-29',
      adminPhones: validPhones,
      recipientContentMap: {
        '0976774487': { smsParts: ['Msg A1', 'Msg A2'] },
        '0991234567': { smsParts: ['Msg B1', 'Msg B2', 'Msg B3'] },
      },
    });
    seqStore.addOutboundJob({
      id: 'rpt_seq_1',
      target: 'daily_report',
      eventType: 'librairie_koeur_rapport',
      recipientPhones: validPhones,
      payload: { smsText: 'Seq' },
      status: 'queued',
      attempts: 0,
      reportDate: '2026-12-29',
      smsPartsCount: 5,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    seqStore.addDailyReportTasks(tasks);

    const sentPayloads: Array<Record<string, unknown>> = [];
    const sleepDurations: number[] = [];

    const summary = await dispatchDailyReportTasksSequentially({
      tasks,
      webhookUrl: 'https://trigger.macrodroid.com/test/librairie_koeur_rapport',
      secret: TEST_SECRET,
      store: seqStore,
      sleepFn: async (ms) => {
        sleepDurations.push(ms);
      },
      pauseMs: DAILY_REPORT_SMS_PAUSE_MS,
      dispatchFn: async (_url, payload) => {
        // Strict 7-field contract validation
        assert.deepEqual(
          Object.keys(payload).sort(),
          ['jobId', 'messageId', 'messageIndex', 'phone', 'reportDate', 'smsText', 'totalMessages'],
        );
        assert.equal(validateDailyReportSmsPayload(payload).ok, true);
        sentPayloads.push(payload);
        return { ok: true, attempts: 1, httpStatus: 200, responsePreview: 'OK' };
      },
    });

    assert.equal(summary.dispatched, 5);
    assert.equal(summary.succeeded, 5);
    assert.equal(summary.failed, 0);
    // 4 pauses of exactly 2000ms between 5 sequential calls
    assert.deepEqual(sleepDurations, [2000, 2000, 2000, 2000]);
    // Leading zero preserved as string & sequences NOT interleaved
    assert.deepEqual(
      sentPayloads.map((p) => `${p.phone}:${p.messageIndex}/${p.totalMessages}`),
      [
        '0976774487:1/2',
        '0976774487:2/2',
        '0991234567:1/3',
        '0991234567:2/3',
        '0991234567:3/3',
      ],
    );
    // Webhook 2xx alone MUST leave report as webhook_dispatched (never sms_sent!)
    assert.equal(summary.aggregatedByJob.rpt_seq_1.status, 'webhook_dispatched');
  });

  it('38. Macro 2 echec reseau, persistance apres redemarrage, backoff et reprise des taches non terminees', async () => {
    const persistPath = path.join(tmpDir, 'rpt_retry_store.json');
    const store1 = new KoeurDurableStore(persistPath);
    const tasks = buildDailyReportSmsTasks({
      jobId: 'rpt_retry_1',
      reportDate: '2026-12-29',
      adminPhones: ['0976774487', '0991234567'],
      recipientContentMap: {
        '0976774487': { smsParts: ['A1', 'A2'] },
        '0991234567': { smsParts: ['B1'] },
      },
    });
    store1.addOutboundJob({
      id: 'rpt_retry_1',
      target: 'daily_report',
      eventType: 'librairie_koeur_rapport',
      recipientPhones: ['0976774487', '0991234567'],
      payload: { smsText: 'Retry test' },
      status: 'queued',
      attempts: 0,
      reportDate: '2026-12-29',
      smsPartsCount: 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    store1.addDailyReportTasks(tasks);

    // 11. Simulate failure on A1 -> A2 must NOT be dispatched out of order; B1 (other admin) still dispatches!
    const firstRunCalls: string[] = [];
    const firstRun = await dispatchDailyReportTasksSequentially({
      tasks,
      webhookUrl: 'https://trigger.macrodroid.com/test/librairie_koeur_rapport',
      secret: TEST_SECRET,
      store: store1,
      sleepFn: async () => {},
      dispatchFn: async (_url, payload) => {
        const key = `${payload.phone}:${payload.messageIndex}/${payload.totalMessages}`;
        firstRunCalls.push(key);
        if (key === '0976774487:1/2') {
          return { ok: false, attempts: 2, httpStatus: 503, error: 'Service indisponible' };
        }
        return { ok: true, attempts: 1, httpStatus: 200, responsePreview: 'OK' };
      },
    });
    assert.deepEqual(firstRunCalls, ['0976774487:1/2', '0991234567:1/1']);
    assert.equal(firstRun.failed, 1);
    assert.equal(firstRun.succeeded, 1);
    assert.equal(firstRun.skipped, 1);
    assert.equal(firstRun.aggregatedByJob.rpt_retry_1.status, 'failed');

    // Progressive backoff increases across attempts
    assert.ok(computeDailyReportBackoffMs(2) > computeDailyReportBackoffMs(1));
    assert.ok(computeDailyReportBackoffMs(3) > computeDailyReportBackoffMs(2));

    // 12. Simulate restart (reload from disk before callback arrives for B1)
    const store2 = new KoeurDurableStore(persistPath);
    const reloadedTasks = store2.getDailyReportTasksByJobId('rpt_retry_1');
    assert.equal(reloadedTasks.find((t) => t.messageId === tasks[0].messageId)?.status, 'failed');
    assert.equal(reloadedTasks.find((t) => t.messageId === tasks[1].messageId)?.status, 'queued');
    assert.equal(
      reloadedTasks.find((t) => t.messageId === tasks[2].messageId)?.status,
      'webhook_dispatched',
    );

    // Respect backoff blocks premature retry
    const blockedByBackoff = await dispatchDailyReportTasksSequentially({
      tasks: store2.getPendingDailyReportTasks(),
      webhookUrl: 'https://trigger.macrodroid.com/test/librairie_koeur_rapport',
      secret: TEST_SECRET,
      store: store2,
      respectBackoff: true,
      nowMs: Date.now(),
      sleepFn: async () => {},
      dispatchFn: async () => {
        throw new Error('Ne doit pas appeler avant expiration du backoff');
      },
    });
    assert.equal(blockedByBackoff.dispatched, 0);

    // 13. Manual/due retry sends ONLY A1 then A2, NEVER re-sends B1 (already webhook_dispatched)
    const retryCalls: string[] = [];
    const secondRun = await dispatchDailyReportTasksSequentially({
      tasks: store2.getDailyReportTasksByJobId('rpt_retry_1'),
      webhookUrl: 'https://trigger.macrodroid.com/test/librairie_koeur_rapport',
      secret: TEST_SECRET,
      store: store2,
      respectBackoff: false,
      sleepFn: async () => {},
      dispatchFn: async (_url, payload) => {
        retryCalls.push(`${payload.phone}:${payload.messageIndex}/${payload.totalMessages}`);
        return { ok: true, attempts: 1, httpStatus: 200, responsePreview: 'OK' };
      },
    });
    assert.deepEqual(retryCalls, ['0976774487:1/2', '0976774487:2/2']);
    assert.equal(secondRun.succeeded, 2);
    assert.equal(secondRun.skipped, 1);
    assert.equal(aggregateDailyReportJobStatus(store2, 'rpt_retry_1')?.status, 'webhook_dispatched');
  });

  it('39. Nouveau parcours paiement : routes protegees, expiration 20 min non prolongeable et absence envoi SMS clients', async () => {
    // Unauthenticated order registration rejected
    const unauthReg = await postJson(port, '/api/orders/register', {
      id: 'LK-TEST-REG-1',
      currency: 'CDF',
      subtotal: 1000,
      creditApplied: 0,
      amountDue: 1000,
      payerPhone: '0991112233',
      items: [{ bookId: 'comment-prier', title: 'Comment prier', unitPrice: 1000 }],
    });
    assert.equal(unauthReg.status, 401);

    // Unauthenticated my-statuses rejected
    const statusResp = await new Promise<number>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/api/orders/my-statuses`, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        })
        .on('error', reject);
    });
    assert.equal(statusResp, 401);

    // Client SMS dispatch route no longer sends any SMS (auth required or 410 disabled)
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    const drawerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'),
      'utf-8',
    );
    const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');
    assert.ok(!appSource.includes('/api/macrodroid/dispatch-client-sms'));
    assert.ok(!appSource.includes('validation_code_sms'));
    assert.ok(!drawerSource.includes('smsDispatchByOrder'));
    assert.ok(serverSource.includes('res.status(410)'));
    assert.ok(serverSource.includes("if (job.target === 'clients') continue;"));

    // Store upsert never extends an existing 20-minute expiration window or downgrades confirmed
    const expStore = new KoeurDurableStore(path.join(tmpDir, 'exp_store.json'));
    const t0 = 1_700_000_000_000;
    expStore.upsertMirroredOrder(
      makeOrder({ id: 'LK-EXP-LOCK', status: 'pending_payment', expiresAtMs: t0 + 20 * 60_000 }),
    );
    const updated = expStore.upsertMirroredOrder(
      makeOrder({ id: 'LK-EXP-LOCK', status: 'pending_payment', expiresAtMs: t0 + 99 * 60_000 }),
    );
    assert.equal(updated.expiresAtMs, t0 + 20 * 60_000);

    // After 20 min, expireOverdueMirroredOrders marks order expired
    assert.equal(expStore.expireOverdueMirroredOrders(t0 + 20 * 60_000), 1);
    assert.equal(
      expStore.getMirroredOrders().find((o) => o.id === 'LK-EXP-LOCK')?.status,
      'expired',
    );
  });

  it('40. /api/macrodroid/confirm avec rawSms seul : rapprochement, deblocage durable et deduplication', async () => {
    const flowStore = new KoeurDurableStore(path.join(tmpDir, 'flow_confirm_store.json'));
    const nowMs = Date.now();
    flowStore.upsertMirroredOrder(
      makeOrder({
        id: 'LK-RAW-1',
        currency: 'CDF',
        amountDue: 1000,
        payerPhone: '0998887766',
        status: 'pending_payment',
        expiresAtMs: nowMs + 20 * 60_000,
        codeValidated: false,
      }),
    );

    const flowApp = createApp(flowStore);
    let flowServer!: http.Server;
    let flowPort = 0;
    await new Promise<void>((resolve) => {
      flowServer = flowApp.listen(0, '127.0.0.1', () => {
        const addr = flowServer.address();
        flowPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      // Forward ONLY senderNumber + rawSms (no pre-extracted fields!)
      const rawPayload = {
        senderNumber: '436',
        rawSms:
          'Trans ID: CI261229.1800.RAW1. Vous avez recu 1 000 CDF de 0998887766 PAUL KASSONGO.',
        receivedAt: new Date(nowMs + 60_000).toISOString(),
      };
      const first = await postJson(flowPort, '/api/macrodroid/confirm', rawPayload, {
        'x-macrodroid-secret': TEST_SECRET,
      });
      assert.equal(first.status, 202);
      assert.equal(first.data.reconciliationStatus, 'matched');
      assert.equal(first.data.senderVerified, 'verified');
      // Never trusts MacroDroid or returns auto-validated flag in HTTP 202
      assert.equal(first.data.paymentValidated, false);

      // Durable server store must now reflect confirmed + unlocked order
      const reloaded = new KoeurDurableStore(path.join(tmpDir, 'flow_confirm_store.json'));
      const orderAfter = reloaded.getMirroredOrders().find((o) => o.id === 'LK-RAW-1');
      assert.equal(orderAfter?.status, 'confirmed');
      assert.equal(orderAfter?.codeValidated, true);

      // Duplicate transaction ref must be rejected (409) and never double-match another order
      flowStore.upsertMirroredOrder(
        makeOrder({
          id: 'LK-RAW-2',
          currency: 'CDF',
          amountDue: 1000,
          payerPhone: '0998887766',
          status: 'pending_payment',
          expiresAtMs: nowMs + 20 * 60_000,
          codeValidated: false,
        }),
      );
      const dup = await postJson(flowPort, '/api/macrodroid/confirm', rawPayload, {
        'x-macrodroid-secret': TEST_SECRET,
      });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.status, 'duplicate');
      assert.equal(
        flowStore.getMirroredOrders().find((o) => o.id === 'LK-RAW-2')?.status,
        'pending_payment',
      );
    } finally {
      await new Promise<void>((resolve) => flowServer.close(() => resolve()));
    }
  });

  it('41. Ambiguite et expiration sur /api/macrodroid/confirm : needs_review et refus validation auto', async () => {
    const revStore = new KoeurDurableStore(path.join(tmpDir, 'review_store.json'));
    const nowMs = Date.now();
    // 2 competing pending orders for same CDF payer
    revStore.upsertMirroredOrder(
      makeOrder({
        id: 'LK-AMB-A',
        currency: 'CDF',
        amountDue: 1000,
        payerPhone: '0971112222',
        status: 'pending_payment',
        expiresAtMs: nowMs + 20 * 60_000,
      }),
    );
    revStore.upsertMirroredOrder(
      makeOrder({
        id: 'LK-AMB-B',
        currency: 'CDF',
        amountDue: 1000,
        payerPhone: '0971112222',
        status: 'pending_payment',
        expiresAtMs: nowMs + 20 * 60_000,
      }),
    );
    // Expired order for another payer
    revStore.upsertMirroredOrder(
      makeOrder({
        id: 'LK-LATE-1',
        currency: 'CDF',
        amountDue: 1000,
        payerPhone: '0973334444',
        status: 'pending_payment',
        expiresAtMs: nowMs - 60_000,
      }),
    );

    const revApp = createApp(revStore);
    let revServer!: http.Server;
    let revPort = 0;
    await new Promise<void>((resolve) => {
      revServer = revApp.listen(0, '127.0.0.1', () => {
        const addr = revServer.address();
        revPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const amb = await postJson(
        revPort,
        '/api/macrodroid/confirm',
        {
          senderNumber: '436',
          rawSms: 'Trans ID: CI261229.1801.AMB1. Vous avez recu 1 000 CDF de 0971112222 JEAN.',
          receivedAt: new Date(nowMs + 30_000).toISOString(),
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(amb.status, 202);
      assert.equal(amb.data.reconciliationStatus, 'manual_review');
      assert.equal(
        revStore.getMirroredOrders().find((o) => o.id === 'LK-AMB-A')?.status,
        'needs_review',
      );
      assert.equal(
        revStore.getMirroredOrders().find((o) => o.id === 'LK-AMB-B')?.status,
        'needs_review',
      );

      // Late payment on expired order must NEVER auto-confirm
      const late = await postJson(
        revPort,
        '/api/macrodroid/confirm',
        {
          senderNumber: '436',
          rawSms: 'Trans ID: CI261229.1802.LATE1. Vous avez recu 1 000 CDF de 0973334444 MARIE.',
          receivedAt: new Date(nowMs).toISOString(),
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(late.status, 202);
      assert.equal(late.data.reconciliationStatus, 'manual_review');
      assert.equal(
        revStore.getMirroredOrders().find((o) => o.id === 'LK-LATE-1')?.status,
        'expired',
      );
    } finally {
      await new Promise<void>((resolve) => revServer.close(() => resolve()));
    }
  });

  it('42. Emetteur non verifie sur /api/macrodroid/confirm : jamais confirme automatiquement', async () => {
    const secStore = new KoeurDurableStore(path.join(tmpDir, 'sender_store.json'));
    const nowMs = Date.now();
    secStore.upsertMirroredOrder(
      makeOrder({
        id: 'LK-FAKE-1',
        currency: 'CDF',
        amountDue: 1000,
        payerPhone: '0995556666',
        status: 'pending_payment',
        expiresAtMs: nowMs + 20 * 60_000,
      }),
    );

    const secApp = createApp(secStore);
    let secServer!: http.Server;
    let secPort = 0;
    await new Promise<void>((resolve) => {
      secServer = secApp.listen(0, '127.0.0.1', () => {
        const addr = secServer.address();
        secPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const spoofed = await postJson(
        secPort,
        '/api/macrodroid/confirm',
        {
          senderNumber: '0990000000',
          rawSms: 'Trans ID: CI261229.1803.FAKE1. Vous avez recu 1 000 CDF de 0995556666 FAKE.',
          receivedAt: new Date(nowMs + 30_000).toISOString(),
        },
        { 'x-macrodroid-secret': TEST_SECRET },
      );
      assert.equal(spoofed.status, 202);
      assert.equal(spoofed.data.senderVerified, 'unverified_sender');
      assert.equal(spoofed.data.reconciliationStatus, 'manual_review');
      assert.equal(
        secStore.getMirroredOrders().find((o) => o.id === 'LK-FAKE-1')?.status,
        'needs_review',
      );
    } finally {
      await new Promise<void>((resolve) => secServer.close(() => resolve()));
    }
  });

  it('43. Ecran autorisation de paiement : informations requises, copie et messages des 4 statuts', () => {
    const screenSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/PaymentAuthorizationScreen.tsx'),
      'utf-8',
    );
    assert.ok(screenSrc.includes('Votre demande de paiement est enregistrée.'));
    assert.ok(screenSrc.includes('Votre paiement est attendu.'));
    assert.ok(screenSrc.includes('Paiement confirmé ! Votre commande est validée.'));
    assert.ok(screenSrc.includes('Le délai de paiement est expiré.'));
    assert.ok(screenSrc.includes('Votre paiement a été reçu, mais nécessite une vérification'));
    assert.ok(screenSrc.includes('Copier le numéro'));
    assert.ok(screenSrc.includes('formatRemainingTime'));
    assert.ok(!screenSrc.includes('dispatch-client-sms'));
  });

  it('44. ADMIN_PIN absent ou invalide : acces admin refuse (503) sans contournement', async () => {
    const prevPin = process.env.ADMIN_PIN;
    delete process.env.ADMIN_PIN;
    const pinStore = new KoeurDurableStore(path.join(tmpDir, 'pin_unconfigured_store.json'));
    const pinApp = createApp(pinStore, { adminSession: { failedAttemptDelayMs: 0 } });
    let pinServer!: http.Server;
    let pinPort = 0;
    await new Promise<void>((resolve) => {
      pinServer = pinApp.listen(0, '127.0.0.1', () => {
        const addr = pinServer.address();
        pinPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    try {
      const sessRes = await new Promise<{ status: number; body: Record<string, unknown> }>(
        (resolve, reject) => {
          http
            .get(`http://127.0.0.1:${pinPort}/api/admin/auth/session`, (res) => {
              let raw = '';
              res.on('data', (d) => (raw += d));
              res.on('end', () =>
                resolve({ status: res.statusCode || 0, body: JSON.parse(raw || '{}') }),
              );
            })
            .on('error', reject);
        },
      );
      assert.equal(sessRes.status, 200);
      assert.equal(sessRes.body.configured, false);
      assert.equal(sessRes.body.authenticated, false);

      const loginUnconf = await postJson(pinPort, '/api/admin/auth/login', { pin: '1234' });
      assert.equal(loginUnconf.status, 503);
      assert.ok(String(loginUnconf.data.error || '').includes('ADMIN_PIN'));

      // Invalid format (3 digits) also keeps access blocked
      process.env.ADMIN_PIN = '123';
      const loginInvalidCfg = await postJson(pinPort, '/api/admin/auth/login', { pin: '123' });
      assert.equal(loginInvalidCfg.status, 503);

      // Admin API route returns 503 when ADMIN_PIN is unset
      const statusCode = await getStatus(pinPort, '/api/admin/integration-status');
      assert.equal(statusCode, 503);
    } finally {
      if (prevPin === undefined) delete process.env.ADMIN_PIN;
      else process.env.ADMIN_PIN = prevPin;
      await new Promise<void>((resolve) => pinServer.close(() => resolve()));
    }
  });

  it('45. Authentification PIN valide, cookie HttpOnly, protection API, CSRF et absence de fuite du PIN', async () => {
    const prevPin = process.env.ADMIN_PIN;
    const TEST_PIN = '7392';
    process.env.ADMIN_PIN = TEST_PIN;
    const secStore = new KoeurDurableStore(path.join(tmpDir, 'pin_auth_store.json'));
    const secApp = createApp(secStore, { adminSession: { failedAttemptDelayMs: 0 } });
    let secServer!: http.Server;
    let secPort = 0;
    await new Promise<void>((resolve) => {
      secServer = secApp.listen(0, '127.0.0.1', () => {
        const addr = secServer.address();
        secPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    const rawReq = (
      method: string,
      urlPath: string,
      opts: { body?: unknown; headers?: Record<string, string> } = {},
    ) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders; raw: string }>(
        (resolve, reject) => {
          const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port: secPort,
              path: urlPath,
              method,
              headers: {
                ...(payload
                  ? {
                      'Content-Type': 'application/json',
                      'Content-Length': String(Buffer.byteLength(payload)),
                    }
                  : {}),
                ...(opts.headers || {}),
              },
            },
            (res) => {
              let raw = '';
              res.on('data', (d) => (raw += d));
              res.on('end', () =>
                resolve({ status: res.statusCode || 0, headers: res.headers, raw }),
              );
            },
          );
          req.on('error', reject);
          if (payload) req.write(payload);
          req.end();
        },
      );

    try {
      // Unauthenticated direct access to ALL admin API routes MUST be refused (401)
      assert.equal((await rawReq('GET', '/api/admin/integration-status')).status, 401);
      assert.equal((await rawReq('GET', '/api/admin/overview')).status, 401);
      assert.equal((await rawReq('POST', '/api/admin/sync-orders', { body: { orders: [] } })).status, 401);
      assert.equal((await rawReq('POST', '/api/admin/reconcile-confirmation', { body: {} })).status, 401);
      assert.equal((await rawReq('POST', '/api/admin/ack-confirmation', { body: {} })).status, 401);
      assert.equal((await rawReq('POST', '/api/admin/retry-outbox', { body: {} })).status, 401);
      assert.equal((await rawReq('POST', '/api/macrodroid/send-daily-report', { body: {} })).status, 401);

      // Even with a Firebase Bearer header alone (without PIN cookie), admin routes return 401
      const bearerOnly = await rawReq('GET', '/api/admin/integration-status', {
        headers: { Authorization: 'Bearer fake-client-firebase-jwt' },
      });
      assert.equal(bearerOnly.status, 401);

      // Wrong PIN and partially matching PIN return the EXACT same generic error (no digit leak)
      const wrong1 = await rawReq('POST', '/api/admin/auth/login', { body: { pin: '0000' } });
      const wrong2 = await rawReq('POST', '/api/admin/auth/login', { body: { pin: '7391' } });
      assert.equal(wrong1.status, 401);
      assert.equal(wrong2.status, 401);
      assert.equal(wrong1.raw, wrong2.raw);
      assert.ok(!wrong2.raw.includes(TEST_PIN));

      // Correct PIN issues HttpOnly session cookie
      const okLogin = await rawReq('POST', '/api/admin/auth/login', { body: { pin: TEST_PIN } });
      assert.equal(okLogin.status, 200);
      assert.ok(!okLogin.raw.includes(TEST_PIN));
      const setCookie = Array.isArray(okLogin.headers['set-cookie'])
        ? okLogin.headers['set-cookie'][0]
        : okLogin.headers['set-cookie'];
      assert.ok(setCookie && setCookie.includes('koeur_admin_session='));
      assert.ok(setCookie.includes('HttpOnly'));
      assert.ok(setCookie.includes('SameSite='));
      const cookiePair = setCookie.split(';')[0];

      // Headers on admin endpoints include no-store and noindex
      const statusAuth = await rawReq('GET', '/api/admin/integration-status', {
        headers: { Cookie: cookiePair },
      });
      assert.equal(statusAuth.status, 200);
      assert.ok(!statusAuth.raw.includes(TEST_PIN));
      assert.match(String(statusAuth.headers['cache-control'] || ''), /no-store/);
      assert.match(String(statusAuth.headers['x-robots-tag'] || ''), /noindex/);

      const overviewAuth = await rawReq('GET', '/api/admin/overview', {
        headers: { Cookie: cookiePair },
      });
      assert.equal(overviewAuth.status, 200);

      // Cross-origin CSRF POST with valid cookie MUST be rejected (403)
      const csrf = await rawReq('POST', '/api/admin/sync-orders', {
        body: { orders: [] },
        headers: {
          Cookie: cookiePair,
          Origin: 'https://evil-attacker.example',
        },
      });
      assert.equal(csrf.status, 403);

      // Same-origin POST with valid cookie succeeds
      const sameOrigin = await rawReq('POST', '/api/admin/sync-orders', {
        body: { orders: [] },
        headers: {
          Cookie: cookiePair,
          Origin: `http://127.0.0.1:${secPort}`,
        },
      });
      assert.equal(sameOrigin.status, 200);

      // Audit logs NEVER contain the raw PIN
      const auditRaw = JSON.stringify(secStore.getAuditLogs(100));
      assert.ok(!auditRaw.includes(TEST_PIN));

      // Public config never exposes admin PIN or private admin data
      const pubCfg = await rawReq('GET', '/api/public/config');
      assert.equal(pubCfg.status, 200);
      assert.ok(!pubCfg.raw.includes(TEST_PIN));
      assert.ok(!pubCfg.raw.includes('inboundConfirmations'));
      assert.ok(!pubCfg.raw.includes('auditLogs'));

      // Logout revokes session server-side immediately
      const logoutRes = await rawReq('POST', '/api/admin/auth/logout', {
        headers: { Cookie: cookiePair },
      });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await rawReq('GET', '/api/admin/integration-status', {
        headers: { Cookie: cookiePair },
      });
      assert.equal(afterLogout.status, 401);
    } finally {
      if (prevPin === undefined) delete process.env.ADMIN_PIN;
      else process.env.ADMIN_PIN = prevPin;
      await new Promise<void>((resolve) => secServer.close(() => resolve()));
    }
  });

  it('46. Expiration de session admin et limitation anti-brute-force (429)', async () => {
    const prevPin = process.env.ADMIN_PIN;
    process.env.ADMIN_PIN = '4826';
    const rlStore = new KoeurDurableStore(path.join(tmpDir, 'pin_rl_store.json'));
    const rlApp = createApp(rlStore, {
      adminSession: { ttlMs: 80, failedAttemptDelayMs: 0 },
    });
    let rlServer!: http.Server;
    let rlPort = 0;
    await new Promise<void>((resolve) => {
      rlServer = rlApp.listen(0, '127.0.0.1', () => {
        const addr = rlServer.address();
        rlPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    const rawReq = (
      method: string,
      urlPath: string,
      opts: { body?: unknown; headers?: Record<string, string> } = {},
    ) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders }>(
        (resolve, reject) => {
          const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port: rlPort,
              path: urlPath,
              method,
              headers: {
                ...(payload
                  ? {
                      'Content-Type': 'application/json',
                      'Content-Length': String(Buffer.byteLength(payload)),
                    }
                  : {}),
                ...(opts.headers || {}),
              },
            },
            (res) => {
              res.resume();
              res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers }));
            },
          );
          req.on('error', reject);
          if (payload) req.write(payload);
          req.end();
        },
      );

    try {
      // Login, verify active, wait for TTL expiration, verify 401
      const login = await rawReq('POST', '/api/admin/auth/login', { body: { pin: '4826' } });
      assert.equal(login.status, 200);
      const setCookie = Array.isArray(login.headers['set-cookie'])
        ? login.headers['set-cookie'][0]
        : login.headers['set-cookie'];
      const cookiePair = setCookie!.split(';')[0];

      assert.equal(
        (await rawReq('GET', '/api/admin/overview', { headers: { Cookie: cookiePair } })).status,
        200,
      );
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        (await rawReq('GET', '/api/admin/overview', { headers: { Cookie: cookiePair } })).status,
        401,
      );

      // 5 failed attempts allowed, 6th blocked with 429 + Retry-After
      for (let i = 0; i < 5; i++) {
        const res = await rawReq('POST', '/api/admin/auth/login', { body: { pin: '1111' } });
        assert.equal(res.status, 401);
      }
      const blocked = await rawReq('POST', '/api/admin/auth/login', { body: { pin: '4826' } });
      assert.equal(blocked.status, 429);
      assert.ok(blocked.headers['retry-after']);
    } finally {
      if (prevPin === undefined) delete process.env.ADMIN_PIN;
      else process.env.ADMIN_PIN = prevPin;
      await new Promise<void>((resolve) => rlServer.close(() => resolve()));
    }
  });

  it('47. Isolation UI publique vs /administration et absence de PIN stocke cote navigateur', () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    const headerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/Header.tsx'),
      'utf-8',
    );
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf-8');
    const pinLoginSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminPinLogin.tsx'),
      'utf-8',
    );
    const portalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminPortal.tsx'),
      'utf-8',
    );
    const configSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/config.ts'), 'utf-8');

    // Public client UI has ZERO admin references
    assert.ok(!appSrc.includes('AdminDashboard'));
    assert.ok(!appSrc.includes('ADMIN_EMAIL'));
    assert.ok(!appSrc.includes('isAdmin'));
    assert.ok(!appSrc.includes('/administration'));
    assert.ok(!headerSrc.includes('Administration'));
    assert.ok(!headerSrc.includes('isAdmin'));
    assert.ok(!headerSrc.includes('/administration'));

    // Dedicated lazy-loaded route for /administration
    assert.ok(mainSrc.includes("'/administration'"));
    assert.ok(mainSrc.includes('lazy(() => import'));

    // Never store PIN in localStorage/sessionStorage and no default PIN in server/config.ts
    assert.ok(!pinLoginSrc.includes('localStorage'));
    assert.ok(!pinLoginSrc.includes('sessionStorage'));
    assert.ok(!portalSrc.includes('localStorage'));
    assert.ok(!portalSrc.includes('sessionStorage'));
    assert.ok(configSrc.includes('process.env.ADMIN_PIN'));
    assert.ok(!/ADMIN_PIN\s*\|\|\s*['"]\d{4}['"]/.test(configSrc));
  });
});
