import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { Loader2, LogIn, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ADMIN_EMAIL,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  DailyReportRecord,
  OrderRecord,
  PublicAppConfig,
  UserProfile,
} from '../types';
import { normalizeName, sanitizeDocId } from '../utils/crypto';
import { AdminDashboard } from './AdminDashboard';
import { AdminPinLogin } from './AdminPinLogin';

const FALLBACK_PUBLIC_CONFIG: PublicAppConfig = {
  appName: 'Librairie Kœur',
  beneficiaryName: 'Mampusu Genny',
  beneficiaryPhone: '0962159170',
  paymentWindowMinutes: 20,
  usdToCdfRate: 2850,
  supportedPrefixes: [
    '080', '081', '082', '083', '084', '085', '089',
    '090', '091', '096', '097', '098', '099',
  ],
  trustedSmsSenders: ['436'],
  provisionalMacroIds: {
    clientsEvents: 'librairie-koeur-events-v1',
    dailyReport: 'librairie-koeur-daily-report-v2',
  },
  ussdGuides: [],
  publicBaseUrl: null,
  confirmEndpointPath: '/api/macrodroid/confirm',
};

interface ServerOverviewOrder {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  currency: OrderRecord['currency'];
  subtotal: number;
  creditApplied: number;
  amountDue: number;
  payerPhone: string;
  payerName?: string;
  status: OrderRecord['status'];
  expiresAtMs: number;
  items: OrderRecord['items'];
  surplusAmount: number;
  surplusChoice: OrderRecord['surplusChoice'];
  refundStatus: OrderRecord['refundStatus'];
  netRefundAmount: number;
  codeValidated: boolean;
  createdAtIso?: string;
}

export default function AdminPortal() {
  const [sessionState, setSessionState] = useState<'loading' | 'unconfigured' | 'locked' | 'authenticated'>('loading');
  const [sessionExpiresAtMs, setSessionExpiresAtMs] = useState<number | null>(null);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [config, setConfig] = useState<PublicAppConfig>(FALLBACK_PUBLIC_CONFIG);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [isFirebaseAdmin, setIsFirebaseAdmin] = useState(false);

  const [firestoreOrders, setFirestoreOrders] = useState<OrderRecord[]>([]);
  const [serverOrders, setServerOrders] = useState<OrderRecord[]>([]);
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);
  const [firestoreReports, setFirestoreReports] = useState<DailyReportRecord[]>([]);
  const [serverReports, setServerReports] = useState<DailyReportRecord[]>([]);

  const showToast = useCallback((message: string) => setToastMessage(message), []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) {
        setSessionState('locked');
        return;
      }
      const data = (await res.json()) as {
        configured?: boolean;
        authenticated?: boolean;
        expiresAtMs?: number;
      };
      if (!data.configured) {
        setSessionState('unconfigured');
        setSessionExpiresAtMs(null);
        return;
      }
      if (data.authenticated) {
        setSessionState('authenticated');
        setSessionExpiresAtMs(typeof data.expiresAtMs === 'number' ? data.expiresAtMs : null);
      } else {
        setSessionState('locked');
        setSessionExpiresAtMs(null);
      }
    } catch {
      setSessionState('locked');
      setLoginNotice('Impossible de joindre le serveur.');
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  // Enforce automatic return to PIN screen when session expiry timer elapses
  useEffect(() => {
    if (sessionState !== 'authenticated' || !sessionExpiresAtMs) return;
    const remainingMs = sessionExpiresAtMs - Date.now();
    if (remainingMs <= 0) {
      setSessionState('locked');
      setSessionExpiresAtMs(null);
      setLoginNotice('Votre session a expiré. Veuillez saisir à nouveau votre code PIN.');
      return;
    }
    const timer = window.setTimeout(() => {
      setSessionState('locked');
      setSessionExpiresAtMs(null);
      setLoginNotice('Votre session a expiré. Veuillez saisir à nouveau votre code PIN.');
    }, remainingMs + 200);
    return () => window.clearTimeout(timer);
  }, [sessionState, sessionExpiresAtMs]);

  const handleSessionExpired = useCallback(() => {
    setSessionState('locked');
    setSessionExpiresAtMs(null);
    setFirestoreOrders([]);
    setServerOrders([]);
    setAdminUsers([]);
    setFirestoreReports([]);
    setServerReports([]);
    setLoginNotice('Session expirée. Veuillez saisir à nouveau votre code PIN.');
  }, []);

  const handleAdminLogout = useCallback(async () => {
    try {
      await fetch('/api/admin/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'LibrairieKoeur' },
      });
    } finally {
      setSessionState('locked');
      setSessionExpiresAtMs(null);
      setFirestoreOrders([]);
      setServerOrders([]);
      setAdminUsers([]);
      setFirestoreReports([]);
      setServerReports([]);
      setLoginNotice('Vous êtes déconnecté de l’administration.');
    }
  }, []);

  // Load config & server overview ONLY after PIN authentication succeeds
  useEffect(() => {
    if (sessionState !== 'authenticated') return;
    let cancelled = false;

    fetch('/api/public/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicAppConfig | null) => {
        if (!cancelled && data) setConfig(data);
      })
      .catch(() => {});

    getDoc(doc(db, 'settings', 'public'))
      .then((snap) => {
        if (!cancelled && snap.exists()) {
          const data = snap.data() as Partial<PublicAppConfig>;
          setConfig((prev) => ({
            ...prev,
            ...(data.beneficiaryName ? { beneficiaryName: data.beneficiaryName } : {}),
            ...(data.beneficiaryPhone ? { beneficiaryPhone: data.beneficiaryPhone } : {}),
            ...(typeof data.usdToCdfRate === 'number' ? { usdToCdfRate: data.usdToCdfRate } : {}),
            ...(Array.isArray(data.supportedPrefixes)
              ? { supportedPrefixes: data.supportedPrefixes }
              : {}),
            ...(Array.isArray(data.trustedSmsSenders)
              ? { trustedSmsSenders: data.trustedSmsSenders }
              : {}),
          }));
        }
      })
      .catch(() => {});

    const fetchOverview = async () => {
      try {
        const res = await fetch('/api/admin/overview', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.status === 401) {
          if (!cancelled) handleSessionExpired();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as {
          orders?: ServerOverviewOrder[];
          dailyReports?: DailyReportRecord[];
        };
        if (cancelled) return;
        if (Array.isArray(data.orders)) {
          setServerOrders(
            data.orders.map((o) => ({
              id: o.id,
              userId: o.userId,
              userEmail: o.userEmail,
              userName: o.userName,
              currency: o.currency,
              subtotal: o.subtotal,
              creditApplied: o.creditApplied,
              amountDue: o.amountDue,
              payerPhone: o.payerPhone,
              ...(o.payerName ? { payerName: o.payerName } : {}),
              beneficiaryName: config.beneficiaryName,
              beneficiaryPhone: config.beneficiaryPhone,
              status: o.status,
              expiresAtMs: o.expiresAtMs,
              items: o.items,
              codeValidated: Boolean(o.codeValidated),
              surplusAmount: o.surplusAmount ?? 0,
              surplusChoice: o.surplusChoice ?? 'none',
              transferFee: 0,
              netRefundAmount: o.netRefundAmount ?? 0,
              refundStatus: o.refundStatus ?? 'none',
              createdAt: o.createdAtIso,
            })),
          );
        }
        if (Array.isArray(data.dailyReports)) {
          setServerReports(data.dailyReports);
        }
      } catch {
        // Non-blocking fallback
      }
    };
    void fetchOverview();

    return () => {
      cancelled = true;
    };
  }, [sessionState, config.beneficiaryName, config.beneficiaryPhone, handleSessionExpired]);

  // Listen to Firebase Auth state strictly inside /administration AFTER PIN unlock
  useEffect(() => {
    if (sessionState !== 'authenticated') return;
    const unsub = onAuthStateChanged(auth, (user) => {
      setFbUser(user);
      const emailLower = (user?.email || '').toLowerCase();
      setIsFirebaseAdmin(Boolean(user?.emailVerified && emailLower === ADMIN_EMAIL));
    });
    return unsub;
  }, [sessionState]);

  // Live Firestore admin listeners (only when BOTH PIN session AND authorized Google account are active)
  useEffect(() => {
    if (sessionState !== 'authenticated' || !fbUser || !isFirebaseAdmin) return;
    const unsubOrders = onSnapshot(
      query(collection(db, 'orders'), limit(100)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as OrderRecord);
        list.sort((a, b) => (b.expiresAtMs || 0) - (a.expiresAtMs || 0));
        setFirestoreOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders'),
    );
    const unsubUsers = onSnapshot(
      query(collection(db, 'users'), limit(100)),
      (snap) => setAdminUsers(snap.docs.map((d) => d.data() as UserProfile)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'users'),
    );
    const unsubReports = onSnapshot(
      query(collection(db, 'daily_reports'), limit(30)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as DailyReportRecord);
        list.sort((a, b) => b.reportDate.localeCompare(a.reportDate));
        setFirestoreReports(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'daily_reports'),
    );
    return () => {
      unsubOrders();
      unsubUsers();
      unsubReports();
    };
  }, [sessionState, fbUser, isFirebaseAdmin]);

  const effectiveOrders = useMemo(() => {
    if (isFirebaseAdmin && firestoreOrders.length > 0) return firestoreOrders;
    return serverOrders;
  }, [isFirebaseAdmin, firestoreOrders, serverOrders]);

  const effectiveReports = useMemo(() => {
    if (isFirebaseAdmin && firestoreReports.length > 0) return firestoreReports;
    return serverReports;
  }, [isFirebaseAdmin, firestoreReports, serverReports]);

  const handleLinkFirebaseAdmin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch {
      showToast('Connexion Google annulée ou refusée.');
    }
  };

  const handleUnlinkFirebaseAdmin = async () => {
    await signOut(auth);
    setFirestoreOrders([]);
    setAdminUsers([]);
    setFirestoreReports([]);
  };

  // --- Admin Firestore actions (preserved identically) ---
  const handleAdminConfirmPayment = async (params: {
    order: OrderRecord;
    transactionRef: string;
    amountReceived: number;
    transferFee?: number;
  }) => {
    if (!isFirebaseAdmin) {
      showToast('Connectez votre compte Google administrateur pour confirmer dans Firestore.');
      return;
    }
    const cleanRef = sanitizeDocId(params.transactionRef);
    const txRef = doc(db, 'transactions', cleanRef);
    try {
      const existingTx = await getDoc(txRef);
      if (existingTx.exists()) {
        showToast('Cette référence de transaction a déjà été utilisée.');
        return;
      }

      const surplus = Math.max(0, params.amountReceived - params.order.amountDue);
      const fee = Math.max(0, params.transferFee || 0);
      const netRefund = Math.max(0, surplus - fee);

      await setDoc(txRef, {
        transactionRef: cleanRef,
        currency: params.order.currency,
        amountReceived: params.amountReceived,
        payerName: params.order.payerName || '',
        payerPhone: params.order.payerPhone,
        rawSms: `Confirmation admin ${cleanRef}`,
        matchedOrderId: params.order.id,
        status: 'matched',
        receivedAt: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });

      if (params.order.creditApplied > 0) {
        const userSnap = await getDoc(doc(db, 'users', params.order.userId));
        if (userSnap.exists()) {
          const u = userSnap.data() as UserProfile;
          await updateDoc(doc(db, 'users', params.order.userId), {
            creditUsd:
              params.order.currency === 'USD'
                ? Math.max(0, (u.creditUsd || 0) - params.order.creditApplied)
                : u.creditUsd || 0,
            creditCdf:
              params.order.currency === 'CDF'
                ? Math.max(0, (u.creditCdf || 0) - params.order.creditApplied)
                : u.creditCdf || 0,
            updatedAt: serverTimestamp(),
          });
        }
      }

      await updateDoc(doc(db, 'orders', params.order.id), {
        status: 'confirmed',
        codeValidated: true,
        transactionRef: cleanRef,
        amountReceived: params.amountReceived,
        surplusAmount: surplus,
        transferFee: fee,
        netRefundAmount: netRefund,
        updatedAt: serverTimestamp(),
      });

      const updatedList = effectiveOrders.map((o) =>
        o.id === params.order.id
          ? {
              ...o,
              status: 'confirmed' as const,
              codeValidated: true,
              surplusAmount: surplus,
              netRefundAmount: netRefund,
            }
          : o,
      );
      if (!updatedList.some((o) => o.id === params.order.id)) {
        updatedList.push({
          ...params.order,
          status: 'confirmed',
          codeValidated: true,
          surplusAmount: surplus,
          netRefundAmount: netRefund,
        });
      }
      const syncRes = await fetch('/api/admin/sync-orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LibrairieKoeur',
        },
        body: JSON.stringify({
          orders: updatedList.map((o) => ({
            id: o.id,
            userId: o.userId,
            userEmail: o.userEmail,
            userName: normalizeName(o.userName),
            currency: o.currency,
            subtotal: o.subtotal,
            creditApplied: o.creditApplied,
            amountDue: o.amountDue,
            payerPhone: o.payerPhone,
            ...(o.payerName ? { payerName: normalizeName(o.payerName) } : {}),
            status: o.status,
            expiresAtMs: o.expiresAtMs,
            items: o.items.map((i) => ({
              bookId: i.bookId,
              title: i.title,
              unitPrice: i.unitPrice,
            })),
            surplusAmount: o.surplusAmount,
            surplusChoice: o.surplusChoice,
            refundStatus: o.refundStatus,
            netRefundAmount: o.netRefundAmount,
            codeValidated: Boolean(o.codeValidated),
            ...(o.validationCodeHash ? { validationCodeHash: o.validationCodeHash } : {}),
            ...(typeof o.createdAt === 'object' &&
            o.createdAt !== null &&
            'toDate' in o.createdAt &&
            typeof (o.createdAt as { toDate: () => Date }).toDate === 'function'
              ? { createdAtIso: (o.createdAt as { toDate: () => Date }).toDate().toISOString() }
              : typeof o.createdAt === 'string'
                ? { createdAtIso: o.createdAt }
                : {}),
          })),
        }),
      });
      if (syncRes.status === 401) {
        handleSessionExpired();
        return;
      }

      showToast(`Commande ${params.order.id} confirmée — livre débloqué dans l’espace client.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${params.order.id}`);
    }
  };

  const handleMarkRefundCompleted = async (order: OrderRecord, transferFee: number) => {
    if (!isFirebaseAdmin) {
      showToast('Connectez votre compte Google administrateur pour mettre à jour Firestore.');
      return;
    }
    try {
      const net = Math.max(0, order.surplusAmount - transferFee);
      await updateDoc(doc(db, 'orders', order.id), {
        transferFee,
        netRefundAmount: net,
        refundStatus: 'completed',
        refundedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      showToast(`Remboursement clôturé pour ${order.id}`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`);
    }
  };

  const handleSaveDailyReport = async (report: DailyReportRecord) => {
    if (!isFirebaseAdmin) return;
    try {
      await setDoc(doc(db, 'daily_reports', report.reportDate), {
        ...report,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `daily_reports/${report.reportDate}`);
    }
  };

  const handleSavePublicConfig = async (next: Partial<PublicAppConfig>) => {
    if (!isFirebaseAdmin) {
      showToast('Connectez votre compte Google administrateur pour modifier la configuration.');
      return;
    }
    const merged: PublicAppConfig = { ...config, ...next };
    try {
      await setDoc(doc(db, 'settings', 'public'), {
        beneficiaryName: merged.beneficiaryName,
        beneficiaryPhone: merged.beneficiaryPhone,
        usdToCdfRate: merged.usdToCdfRate,
        supportedPrefixes: merged.supportedPrefixes,
        trustedSmsSenders: merged.trustedSmsSenders,
        updatedAt: serverTimestamp(),
      });
      setConfig(merged);
      showToast('Configuration enregistrée.');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/public');
    }
  };

  if (sessionState === 'loading') {
    return (
      <div className="min-h-dvh bg-paper text-ink flex items-center justify-center p-4">
        <div className="inline-flex items-center gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium text-navy shadow-xs">
          <Loader2 className="h-4 w-4 animate-spin text-cobalt" aria-hidden="true" />
          <span>Vérification de la session...</span>
        </div>
      </div>
    );
  }

  if (sessionState !== 'authenticated') {
    return (
      <AdminPinLogin
        configured={sessionState === 'locked'}
        initialMessage={loginNotice}
        onAuthenticated={(expiresAtMs) => {
          setLoginNotice(null);
          setSessionExpiresAtMs(expiresAtMs ?? null);
          setSessionState('authenticated');
        }}
      />
    );
  }

  const firestoreAdminBanner = !isFirebaseAdmin ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cobalt-border bg-cobalt-soft px-3 py-2 text-[11px] text-navy">
      <div className="flex items-center gap-2 min-w-0">
        <ShieldAlert className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
        <span className="leading-snug">
          Synchronisation Firestore : liez le compte Google administrateur pour écrire les
          confirmations et paramètres en direct.
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {fbUser && (
          <button
            type="button"
            onClick={() => void handleUnlinkFirebaseAdmin()}
            className="cursor-pointer rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-muted hover:text-navy"
          >
            Changer
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleLinkFirebaseAdmin()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-cobalt px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cobalt-hover"
        >
          <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Compte Google</span>
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div className="min-h-dvh bg-paper text-ink flex flex-col">
      <AdminDashboard
        orders={effectiveOrders}
        users={adminUsers}
        reports={effectiveReports}
        config={config}
        onConfirmPayment={handleAdminConfirmPayment}
        onMarkRefundCompleted={handleMarkRefundCompleted}
        onSaveReport={handleSaveDailyReport}
        onSavePublicConfig={handleSavePublicConfig}
        onNotify={showToast}
        onSessionExpired={handleSessionExpired}
        onAdminLogout={() => void handleAdminLogout()}
        firestoreAdminBanner={firestoreAdminBanner}
      />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="animate-toast-enter fixed bottom-4 left-1/2 z-[70] -translate-x-1/2 w-[calc(100%-2rem)] sm:w-auto max-w-md rounded-xl bg-navy px-4 py-2.5 text-center text-xs font-semibold text-white shadow-lg leading-snug break-words"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
