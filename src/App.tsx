import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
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
  where,
} from 'firebase/firestore';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardList,
  Feather,
  Heart,
  Home,
  Image as ImageIcon,
  Landmark,
  LayoutGrid,
  Plus,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal } from './components/AuthModal';
import { BookCover } from './components/BookCover';
import { BookDetailModal } from './components/BookDetailModal';
import { BrandMark } from './components/BrandMark';
import { CartDrawer } from './components/CartDrawer';
import { ActivePage, Header } from './components/Header';
import { OrdersPanel } from './components/OrdersPanel';
import { PaymentAuthorizationScreen } from './components/PaymentAuthorizationScreen';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import heroLibrairieImg from './assets/images/hero_librairie_koeur_1798141870156.jpg';
import { BOOKS, CATEGORIES } from './data/books';
import {
  ADMIN_EMAIL,
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  Book,
  BookCategory,
  CartItem,
  DailyReportRecord,
  OrderRecord,
  PaymentCurrency,
  PublicAppConfig,
  SurplusChoice,
  UserProfile,
} from './types';
import {
  convertCdfToUsd,
  formatMoney,
  normalizeName,
  sanitizeDocId,
} from './utils/crypto';

type ActiveFilter = 'Tout' | BookCategory | 'Favoris';
type SortOption = 'selection' | 'price_asc' | 'price_desc' | 'newest';

const STORAGE_KEYS = {
  cart: 'koeur_cart_v2',
  favorites: 'koeur_favorites_v2',
};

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
  ussdGuides: [
    {
      operator: 'Airtel Money',
      steps: [
        'Composez *501# (code à vérifier avant production).',
        'Choisissez « Envoyer de l’argent » puis Airtel ou autre réseau.',
        'Entrez 0962159170 (Mampusu Genny), le montant exact et confirmez.',
      ],
    },
    {
      operator: 'M-Pesa (Vodacom)',
      steps: [
        'Composez *1222# (code à vérifier avant production).',
        'Sélectionnez « Envoyer argent » (vers autre réseau si pris en charge).',
        'Entrez 0962159170 (Mampusu Genny) et le montant exact.',
      ],
    },
    {
      operator: 'Orange Money',
      steps: [
        'Composez *144# (code à vérifier avant production).',
        'Choisissez « Transfert d’argent » et saisissez 0962159170.',
        'Confirmez le montant exact avec votre code secret.',
      ],
    },
  ],
  publicBaseUrl: null,
  confirmEndpointPath: '/api/macrodroid/confirm',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const [config, setConfig] = useState<PublicAppConfig>(FALLBACK_PUBLIC_CONFIG);
  const [activePage, setActivePage] = useState<ActivePage>('store');

  const [cart, setCart] = useState<CartItem[]>(() => {
    const stored = readStorage<Array<Partial<CartItem>>>(STORAGE_KEYS.cart, []);
    const validIds = new Set(BOOKS.map((b) => b.id));
    const seen = new Set<string>();
    const deduped: CartItem[] = [];
    for (const item of stored) {
      if (!item?.bookId || !validIds.has(item.bookId) || seen.has(item.bookId)) continue;
      seen.add(item.bookId);
      const book = BOOKS.find((b) => b.id === item.bookId)!;
      deduped.push({
        bookId: book.id,
        edition: 'Broché' as const,
        unitPriceCdf: book.priceCdf,
        unitPriceUsd: convertCdfToUsd(book.priceCdf, FALLBACK_PUBLIC_CONFIG.usdToCdfRate),
      });
    }
    return deduped;
  });
  const [favorites, setFavorites] = useState<string[]>(() => {
    const stored = readStorage<string[]>(STORAGE_KEYS.favorites, []);
    const validIds = new Set(BOOKS.map((b) => b.id));
    return stored.filter((id) => validIds.has(id));
  });

  const [myOrders, setMyOrders] = useState<OrderRecord[]>([]);
  const [adminOrders, setAdminOrders] = useState<OrderRecord[]>([]);
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);
  const [dailyReports, setDailyReports] = useState<DailyReportRecord[]>([]);

  const [activeFilter, setActiveFilter] = useState<ActiveFilter>('Tout');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('selection');
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authReason, setAuthReason] = useState<string | undefined>(undefined);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [addedFeedbackIds, setAddedFeedbackIds] = useState<Record<string, boolean>>({});
  const [cartPulse, setCartPulse] = useState(false);
  const [activePaymentOrderId, setActivePaymentOrderId] = useState<string | null>(null);
  const [activePaymentOrderFallback, setActivePaymentOrderFallback] =
    useState<OrderRecord | null>(null);
  const [serverOrderStatuses, setServerOrderStatuses] = useState<
    Record<
      string,
      {
        status: OrderRecord['status'];
        expiresAtMs: number;
        surplusAmount: number;
        codeValidated: boolean;
      }
    >
  >({});
  const addLockRef = useRef<Set<string>>(new Set());
  const cartRef = useRef<CartItem[]>(cart);

  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);

  // Persist cart & favorites locally so cart survives authentication
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.cart, JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(favorites));
  }, [favorites]);

  const showToast = useCallback((message: string) => setToastMessage(message), []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  // Load non-secret public backend config + Firestore settings/public override
  useEffect(() => {
    fetch('/api/public/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicAppConfig | null) => {
        if (data) setConfig(data);
      })
      .catch(() => {
        // Offline / fallback config remains active
      });

    getDoc(doc(db, 'settings', 'public'))
      .then((snap) => {
        if (snap.exists()) {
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
      .catch(() => {
        // Default config applies if not seeded yet
      });
  }, []);

  // Auth Readiness Gate
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFbUser(user);
      if (user) {
        const emailLower = (user.email || '').toLowerCase();
        const adminCheck = Boolean(user.emailVerified && emailLower === ADMIN_EMAIL);
        setIsAdmin(adminCheck);

        // Ensure private user profile document exists
        const profileRef = doc(db, 'users', user.uid);
        try {
          const snap = await getDoc(profileRef);
          if (!snap.exists()) {
            const initial: UserProfile = {
              uid: user.uid,
              email: user.email || 'client@librairiekoeur.cd',
              displayName: normalizeName(
                user.displayName || user.email?.split('@')[0] || 'Client',
              ).slice(0, 120),
              creditUsd: 0,
              creditCdf: 0,
            };
            await setDoc(profileRef, {
              ...initial,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            setUserProfile(initial);
          } else {
            setUserProfile(snap.data() as UserProfile);
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
        }
      } else {
        setUserProfile(null);
        setIsAdmin(false);
        setMyOrders([]);
        setAdminOrders([]);
        setAdminUsers([]);
        setDailyReports([]);
        setActivePaymentOrderId(null);
        setActivePaymentOrderFallback(null);
        setServerOrderStatuses({});
        setActivePage((prev) =>
          prev === 'orders' || prev === 'payment' || prev === 'admin' ? 'store' : prev,
        );
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Live subscription to current user's profile credits
  useEffect(() => {
    if (!authReady || !fbUser) return;
    const path = `users/${fbUser.uid}`;
    return onSnapshot(
      doc(db, 'users', fbUser.uid),
      (snap) => {
        if (snap.exists()) {
          setUserProfile(snap.data() as UserProfile);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, path),
    );
  }, [authReady, fbUser]);

  // Live subscription to current user's orders
  useEffect(() => {
    if (!authReady || !fbUser) return;
    const q = query(
      collection(db, 'orders'),
      where('userId', '==', fbUser.uid),
      limit(50),
    );
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as OrderRecord);
        list.sort((a, b) => (b.expiresAtMs || 0) - (a.expiresAtMs || 0));
        setMyOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders'),
    );
  }, [authReady, fbUser]);

  // Lightweight user-scoped sync for server-reconciled MacroDroid confirmations
  useEffect(() => {
    if (!authReady || !fbUser) return;
    if (activePage !== 'payment' && activePage !== 'orders') return;
    let cancelled = false;
    const syncStatuses = async () => {
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token || cancelled) return;
        const res = await fetch('/api/orders/my-statuses', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          orders?: Array<{
            id: string;
            status: OrderRecord['status'];
            expiresAtMs: number;
            surplusAmount: number;
            codeValidated: boolean;
          }>;
        };
        if (cancelled || !Array.isArray(data.orders)) return;
        const map: Record<
          string,
          {
            status: OrderRecord['status'];
            expiresAtMs: number;
            surplusAmount: number;
            codeValidated: boolean;
          }
        > = {};
        for (const o of data.orders) {
          map[o.id] = {
            status: o.status,
            expiresAtMs: o.expiresAtMs,
            surplusAmount: o.surplusAmount,
            codeValidated: o.codeValidated,
          };
        }
        setServerOrderStatuses(map);
      } catch {
        // Non-blocking; Firestore onSnapshot remains primary real-time channel
      }
    };
    void syncStatuses();
    const timer = window.setInterval(() => {
      void syncStatuses();
    }, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [authReady, fbUser, activePage]);

  const effectiveMyOrders = useMemo(() => {
    return myOrders.map((order) => {
      const serverSnap = serverOrderStatuses[order.id];
      if (!serverSnap) return order;
      // Never downgrade a Firestore confirmed order; elevate server-reconciled statuses cleanly
      const nextStatus: OrderRecord['status'] =
        order.status === 'confirmed'
          ? 'confirmed'
          : serverSnap.status === 'confirmed'
            ? 'confirmed'
            : serverSnap.status === 'needs_review' && order.status === 'pending_payment'
              ? 'needs_review'
              : serverSnap.status === 'expired' && order.status === 'pending_payment'
                ? 'expired'
                : order.status;
      return {
        ...order,
        status: nextStatus,
        codeValidated: order.codeValidated || serverSnap.codeValidated,
        surplusAmount: Math.max(order.surplusAmount || 0, serverSnap.surplusAmount || 0),
        expiresAtMs: Math.min(order.expiresAtMs, serverSnap.expiresAtMs || order.expiresAtMs),
      };
    });
  }, [myOrders, serverOrderStatuses]);

  const livePaymentOrder = useMemo(() => {
    if (!activePaymentOrderId) return null;
    const fromLive = effectiveMyOrders.find((o) => o.id === activePaymentOrderId);
    if (fromLive) return fromLive;
    if (activePaymentOrderFallback && activePaymentOrderFallback.id === activePaymentOrderId) {
      const serverSnap = serverOrderStatuses[activePaymentOrderId];
      return serverSnap
        ? {
            ...activePaymentOrderFallback,
            status: serverSnap.status,
            codeValidated: activePaymentOrderFallback.codeValidated || serverSnap.codeValidated,
            surplusAmount: Math.max(
              activePaymentOrderFallback.surplusAmount || 0,
              serverSnap.surplusAmount || 0,
            ),
            expiresAtMs: Math.min(
              activePaymentOrderFallback.expiresAtMs,
              serverSnap.expiresAtMs || activePaymentOrderFallback.expiresAtMs,
            ),
          }
        : activePaymentOrderFallback;
    }
    return null;
  }, [activePaymentOrderId, activePaymentOrderFallback, effectiveMyOrders, serverOrderStatuses]);

  // Admin-only listeners
  useEffect(() => {
    if (!authReady || !fbUser || !isAdmin) return;
    const unsubOrders = onSnapshot(
      query(collection(db, 'orders'), limit(100)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as OrderRecord);
        list.sort((a, b) => (b.expiresAtMs || 0) - (a.expiresAtMs || 0));
        setAdminOrders(list);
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
        setDailyReports(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'daily_reports'),
    );
    return () => {
      unsubOrders();
      unsubUsers();
      unsubReports();
    };
  }, [authReady, fbUser, isAdmin]);

  const cartCount = useMemo(() => cart.length, [cart]);

  const handleAddToCart = useCallback((book: Book): boolean => {
    if (addLockRef.current.has(book.id)) {
      return false;
    }
    if (cartRef.current.some((item) => item.bookId === book.id)) {
      showToast(`« ${book.title} » est déjà dans votre panier`);
      return false;
    }
    addLockRef.current.add(book.id);
    window.setTimeout(() => {
      addLockRef.current.delete(book.id);
    }, 350);

    const nextItem: CartItem = {
      bookId: book.id,
      edition: 'Broché',
      unitPriceCdf: book.priceCdf,
      unitPriceUsd: convertCdfToUsd(book.priceCdf, config.usdToCdfRate),
    };
    setCart((prev) => {
      if (prev.some((item) => item.bookId === book.id)) return prev;
      return [...prev, nextItem];
    });
    cartRef.current = [...cartRef.current, nextItem];

    setAddedFeedbackIds((prev) => ({ ...prev, [book.id]: true }));
    window.setTimeout(() => {
      setAddedFeedbackIds((prev) => {
        if (!prev[book.id]) return prev;
        const copy = { ...prev };
        delete copy[book.id];
        return copy;
      });
    }, 1600);

    setCartPulse(true);
    window.setTimeout(() => setCartPulse(false), 400);

    showToast(`« ${book.title} » ajouté au panier`);
    return true;
  }, [config.usdToCdfRate, showToast]);

  const handleRemoveItem = (bookId: string, edition: CartItem['edition']) => {
    const book = BOOKS.find((b) => b.id === bookId);
    setCart((prev) =>
      prev.filter((item) => !(item.bookId === bookId && item.edition === edition)),
    );
    if (book) {
      showToast(`« ${book.title} » retiré du panier`);
    }
  };

  const handleToggleFavorite = (bookId: string) => {
    const book = BOOKS.find((b) => b.id === bookId);
    setFavorites((prev) => {
      const exists = prev.includes(bookId);
      if (book) {
        showToast(
          exists
            ? `« ${book.title} » retiré des favoris`
            : `« ${book.title} » ajouté aux favoris`,
        );
      }
      return exists ? prev.filter((id) => id !== bookId) : [...prev, bookId];
    });
  };

  const handleCreateLockedOrder = async (params: {
    currency: PaymentCurrency;
    payerPhone: string;
    payerName?: string;
    creditApplied: number;
    subtotal: number;
    amountDue: number;
    items: OrderRecord['items'];
  }): Promise<OrderRecord> => {
    if (!fbUser) {
      throw new Error('Connexion requise.');
    }

    const orderId = `LK-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`;
    let authoritativeExpiresAtMs = Date.now() + config.paymentWindowMinutes * 60 * 1000;

    // Register order on server first so expiration timestamp & durable mirror are authoritative
    try {
      const token = await auth.currentUser?.getIdToken();
      if (token) {
        const regRes = await fetch('/api/orders/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            id: orderId,
            currency: params.currency,
            subtotal: params.subtotal,
            creditApplied: params.creditApplied,
            amountDue: params.amountDue,
            payerPhone: params.payerPhone,
            ...(params.currency === 'USD' && params.payerName
              ? { payerName: normalizeName(params.payerName) }
              : {}),
            items: params.items.map((item) => ({
              bookId: item.bookId,
              title: item.title,
              unitPrice: item.unitPrice,
            })),
          }),
        });
        if (regRes.ok) {
          const regData = (await regRes.json()) as { expiresAtMs?: number };
          if (typeof regData.expiresAtMs === 'number' && regData.expiresAtMs > 0) {
            authoritativeExpiresAtMs = regData.expiresAtMs;
          }
        }
      }
    } catch {
      // Non-blocking fallback if backend is briefly unreachable; Firestore remains authoritative
    }

    const orderPayload: OrderRecord = {
      id: orderId,
      userId: fbUser.uid,
      userEmail: fbUser.email || 'client@librairiekoeur.cd',
      userName: normalizeName(userProfile?.displayName || fbUser.displayName || 'Client').slice(0, 120),
      currency: params.currency,
      subtotal: params.subtotal,
      creditApplied: params.creditApplied,
      amountDue: params.amountDue,
      payerPhone: params.payerPhone,
      ...(params.currency === 'USD' && params.payerName
        ? { payerName: normalizeName(params.payerName) }
        : {}),
      beneficiaryName: config.beneficiaryName,
      beneficiaryPhone: config.beneficiaryPhone,
      status: 'pending_payment',
      expiresAtMs: authoritativeExpiresAtMs,
      items: params.items,
      codeValidated: false,
      surplusAmount: 0,
      surplusChoice: 'none',
      transferFee: 0,
      netRefundAmount: 0,
      refundStatus: 'none',
    };

    try {
      await setDoc(doc(db, 'orders', orderId), {
        ...orderPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `orders/${orderId}`);
    }

    // Clear cart and open the dedicated in-app payment authorization screen immediately (NO client SMS sent)
    setCart([]);
    setCartOpen(false);
    setActivePaymentOrderId(orderId);
    setActivePaymentOrderFallback(orderPayload);
    setActivePage('payment');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    showToast(`Demande ${orderId} enregistrée — autorisation affichée.`);
    return orderPayload;
  };

  const handleExpireOrder = useCallback(async (orderId: string) => {
    try {
      await updateDoc(doc(db, 'orders', orderId), {
        status: 'expired',
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Ignore if already updated or before server clock threshold
    }
  }, []);

  const handleValidateCode = async (order: OrderRecord, submittedCodeHash: string) => {
    try {
      await updateDoc(doc(db, 'orders', order.id), {
        codeValidated: true,
        submittedCodeHash,
        codeUsedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`);
    }
  };

  const handleChooseSurplus = async (
    order: OrderRecord,
    choice: Exclude<SurplusChoice, 'none'>,
  ) => {
    try {
      await updateDoc(doc(db, 'orders', order.id), {
        surplusChoice: choice,
        refundStatus: choice === 'refund' ? 'pending' : 'none',
        updatedAt: serverTimestamp(),
      });
      showToast(
        choice === 'credit'
          ? 'Surplus demandé en crédit client.'
          : 'Demande de remboursement enregistrée.',
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`);
    }
  };

  // --- Admin actions ---
  const handleAdminConfirmPayment = async (params: {
    order: OrderRecord;
    transactionRef: string;
    amountReceived: number;
    transferFee?: number;
  }) => {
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

      // Deduct applied credit from client profile if applicable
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

      // Confirm directly and unlock download in the client space (NO SMS code sent)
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

      // Immediately sync the confirmed order to the server mirror so PDF downloads work at once.
      try {
        const token = await auth.currentUser?.getIdToken();
        if (token) {
          const updatedList = adminOrders.map((o) =>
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
          await fetch('/api/admin/sync-orders', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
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
        }
      } catch {
        // Non-blocking sync; AdminDashboard listener also syncs.
      }

      showToast(`Commande ${params.order.id} confirmée — livre débloqué dans l’espace client.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${params.order.id}`);
    }
  };

  const handleMarkRefundCompleted = async (order: OrderRecord, transferFee: number) => {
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

  const handleSignOut = async () => {
    await signOut(auth);
    setActivePage('store');
    showToast('Vous êtes déconnecté.');
  };

  // Catalog filtering
  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = BOOKS.filter((book) => {
      if (activeFilter === 'Favoris' && !favorites.includes(book.id)) return false;
      if (activeFilter !== 'Tout' && activeFilter !== 'Favoris' && book.category !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        book.title.toLowerCase().includes(q) ||
        book.author.toLowerCase().includes(q) ||
        book.category.toLowerCase().includes(q)
      );
    });
    if (sortBy === 'price_asc') return [...list].sort((a, b) => a.priceCdf - b.priceCdf);
    if (sortBy === 'price_desc') return [...list].sort((a, b) => b.priceCdf - a.priceCdf);
    if (sortBy === 'newest') return [...list].sort((a, b) => b.year - a.year);
    return list;
  }, [activeFilter, searchQuery, sortBy, favorites]);

  const featuredBooks = useMemo(() => BOOKS.filter((b) => b.featured), []);
  const catalogBooks = useMemo(() => BOOKS.filter((b) => !b.featured), []);
  const isFiltered = activeFilter !== 'Tout' || searchQuery.trim().length > 0 || sortBy !== 'selection';

  const getCategoryIcon = (category: ActiveFilter) => {
    switch (category) {
      case 'Tout':
        return LayoutGrid;
      case 'Spiritualité':
        return Sparkles;
      case 'Romans':
        return BookOpen;
      case 'Essais & Histoire':
        return Landmark;
      case 'Poésie':
        return Feather;
      case 'Beaux-livres':
        return ImageIcon;
      case 'Jeunesse':
        return Sun;
      case 'Favoris':
        return Heart;
    }
  };

  const renderBookCard = (book: Book, preferJacket = false) => {
    const isFav = favorites.includes(book.id);
    const isInCart = cart.some((item) => item.bookId === book.id);
    const justAdded = Boolean(addedFeedbackIds[book.id]);
    const usdApprox = convertCdfToUsd(book.priceCdf, config.usdToCdfRate);
    return (
      <article
        key={book.id}
        className="group flex h-full min-w-0 flex-col rounded-2xl border border-line bg-surface p-3 shadow-[0_2px_8px_rgba(11,30,120,0.04)] transition-shadow hover:shadow-[0_8px_22px_rgba(11,30,120,0.09)]"
      >
        <button
          type="button"
          onClick={() => setSelectedBook(book)}
          className="cursor-pointer block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4 rounded-lg"
        >
          <BookCover book={book} preferJacket={preferJacket} />
        </button>

        <div className="mt-3 flex flex-1 min-w-0 flex-col px-0.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-subtle">
            <span className="truncate font-medium">
              {book.category} · PDF
            </span>
            <button
              type="button"
              aria-label={isFav ? `Retirer ${book.title} des favoris` : `Ajouter ${book.title} aux favoris`}
              onClick={() => handleToggleFavorite(book.id)}
              className={`cursor-pointer inline-flex h-8 w-8 -mr-1.5 items-center justify-center rounded-full transition-colors shrink-0 ${
                isFav
                  ? 'text-indigo-cta bg-cobalt-soft'
                  : 'text-ink-subtle hover:text-navy hover:bg-paper'
              }`}
            >
              <Heart className="h-3.5 w-3.5" strokeWidth={1.8} fill={isFav ? 'currentColor' : 'none'} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSelectedBook(book)}
            className="mt-0.5 cursor-pointer text-left font-editorial text-[17px] font-bold leading-[1.22] text-navy transition-colors group-hover:text-cobalt line-clamp-2 break-words"
          >
            {book.title}
          </button>

          <p className="mt-0.5 text-xs text-ink-muted truncate">{book.author}</p>

          <div className="mt-auto pt-3 flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2 border-t border-line/80 pt-2.5 tabular-nums">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[15px] font-extrabold text-navy">
                  {formatMoney(book.priceCdf, 'CDF')}
                </span>
                <span className="text-[11px] font-medium text-ink-subtle">
                  ≈ {formatMoney(usdApprox, 'USD')}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleAddToCart(book)}
              className={`w-full inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-2.5 sm:py-2 text-xs font-semibold transition-all duration-150 active:scale-[0.97] text-center leading-tight min-h-[42px] sm:min-h-[40px] shadow-xs ${
                justAdded
                  ? 'bg-success text-white animate-btn-pop'
                  : isInCart
                    ? 'border border-success-border bg-success-soft text-success hover:bg-success-soft/80'
                    : 'bg-cobalt text-white hover:bg-cobalt-hover'
              }`}
            >
              {justAdded ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.4} aria-hidden="true" />
                  <span>Ajouté</span>
                </>
              ) : isInCart ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
                  <span>Dans le panier</span>
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
                  <span>Ajouter</span>
                </>
              )}
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div id="accueil" className="min-h-screen bg-paper text-ink flex flex-col overflow-x-clip">
      <Header
        activePage={activePage}
        cartCount={cartCount}
        cartPulse={cartPulse}
        isAuthenticated={Boolean(fbUser)}
        isAdmin={isAdmin}
        onNavigate={(page) => {
          if (page === 'orders' && !fbUser) {
            setAuthReason('Connectez-vous avec Google pour consulter vos commandes.');
            setAuthOpen(true);
            return;
          }
          if (page === 'admin' && !isAdmin) return;
          setActivePage(page);
        }}
        onOpenCart={() => setCartOpen(true)}
        onOpenAuth={() => {
          setAuthReason(undefined);
          setAuthOpen(true);
        }}
        onSignOut={() => void handleSignOut()}
      />

      <main className="flex-1 min-h-0 pb-[calc(3.25rem+env(safe-area-inset-bottom))] md:pb-0">
        {activePage === 'payment' && fbUser && livePaymentOrder && (
          <PaymentAuthorizationScreen
            order={livePaymentOrder}
            config={config}
            onGoToOrders={() => {
              setActivePage('orders');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onGoToStore={() => {
              setActivePage('store');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onExpireOrder={handleExpireOrder}
            onNotify={showToast}
          />
        )}

        {activePage === 'orders' && fbUser && (
          <OrdersPanel
            orders={effectiveMyOrders}
            books={BOOKS}
            profile={userProfile}
            onValidateCode={handleValidateCode}
            onChooseSurplus={handleChooseSurplus}
            onExpireOrder={handleExpireOrder}
            onOpenPaymentAuth={(order) => {
              setActivePaymentOrderId(order.id);
              setActivePaymentOrderFallback(order);
              setActivePage('payment');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onNotify={showToast}
          />
        )}

        {activePage === 'admin' && isAdmin && (
          <AdminDashboard
            orders={adminOrders}
            users={adminUsers}
            reports={dailyReports}
            config={config}
            onConfirmPayment={handleAdminConfirmPayment}
            onMarkRefundCompleted={handleMarkRefundCompleted}
            onSaveReport={handleSaveDailyReport}
            onSavePublicConfig={handleSavePublicConfig}
            onNotify={showToast}
          />
        )}

        {activePage === 'store' && (
          <>
            {/* ============ MOBILE ZERO-SCROLL VIEW (< md) ============ */}
            <div className="md:hidden px-2.5 pt-2 pb-2 space-y-2">
              {/* Compact Navy Hero Strip (~86px) */}
              <div className="relative overflow-hidden rounded-2xl border border-line bg-navy shadow-[0_6px_18px_rgba(11,30,120,0.14)]">
                <img
                  src={heroLibrairieImg}
                  alt="Librairie Kœur — livres numériques et littérature francophone"
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 h-full w-full object-cover object-center opacity-50"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-r from-[#07134e]/95 via-[#0b1e78]/85 to-[#0b1e78]/50"
                />
                <div className="relative z-10 flex items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0 text-white">
                    <p className="font-tagline italic text-[13px] text-[#fde047] leading-none">
                      Lire · Apprendre · Réussir
                    </p>
                    <h1 className="mt-1 font-editorial text-[19px] min-[380px]:text-[21px] font-extrabold leading-[1.08] tracking-[-0.02em] text-white truncate">
                      Découvrez notre collection
                    </h1>
                    <p className="mt-0.5 text-[11px] text-white/85 leading-tight truncate">
                      PDF sécurisés · Mobile Money CDF ou USD
                    </p>
                  </div>
                  <div className="shrink-0">
                    <PWAInstallButton />
                  </div>
                </div>
              </div>

              {/* Compact Search + Sort row */}
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle"
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Rechercher un livre..."
                    className="w-full rounded-xl border border-line bg-surface pl-8 pr-7 py-1.5 text-base sm:text-xs text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none min-h-[38px] shadow-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Effacer la recherche"
                      onClick={() => setSearchQuery('')}
                      className="cursor-pointer absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-subtle hover:text-navy"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Trier le catalogue"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="w-[102px] shrink-0 cursor-pointer rounded-xl border border-line bg-surface px-2 py-1.5 text-[11px] font-semibold text-navy focus:border-cobalt focus:outline-none min-h-[38px] shadow-xs"
                >
                  <option value="selection">Sélection</option>
                  <option value="price_asc">Prix +</option>
                  <option value="price_desc">Prix -</option>
                  <option value="newest">Récents</option>
                </select>
              </div>

              {/* Compact Category Pills (32px height) */}
              <div
                aria-label="Catégories"
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-2.5 px-2.5"
              >
                {(['Tout', 'Spiritualité', 'Favoris'] as ActiveFilter[]).map((cat) => {
                  const Icon = getCategoryIcon(cat);
                  const active = activeFilter === cat;
                  const label = cat === 'Favoris' ? `Favoris (${favorites.length})` : cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setActiveFilter(cat)}
                      className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors min-h-[30px] whitespace-nowrap ${
                        active
                          ? 'border-navy bg-navy text-white shadow-xs'
                          : 'border-line bg-surface text-navy hover:border-cobalt-border'
                      }`}
                    >
                      <Icon
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.9}
                        fill={cat === 'Favoris' && active ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
                <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-subtle tabular-nums pl-1">
                  {filteredBooks.length} livre(s)
                </span>
              </div>

              {/* Compact Horizontal Book Card(s) — immediately actionable without scroll */}
              {filteredBooks.length === 0 ? (
                <div className="rounded-2xl border border-line bg-surface px-4 py-6 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                  <p className="font-editorial text-lg font-bold text-navy">
                    Aucun résultat trouvé
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveFilter('Tout');
                      setSearchQuery('');
                      setSortBy('selection');
                    }}
                    className="mt-2.5 cursor-pointer rounded-xl bg-cobalt px-4 py-2 text-xs font-semibold text-white hover:bg-cobalt-hover min-h-[36px]"
                  >
                    Réinitialiser les filtres
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredBooks.map((book) => {
                    const isFav = favorites.includes(book.id);
                    const isInCart = cart.some((item) => item.bookId === book.id);
                    const justAdded = Boolean(addedFeedbackIds[book.id]);
                    const usdApprox = convertCdfToUsd(book.priceCdf, config.usdToCdfRate);
                    return (
                      <article
                        key={book.id}
                        className="flex gap-2.5 rounded-2xl border border-line bg-surface p-2.5 shadow-[0_2px_10px_rgba(11,30,120,0.05)]"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedBook(book)}
                          className="w-[92px] min-[360px]:w-[104px] shrink-0 cursor-pointer rounded-lg focus-visible:outline-2"
                        >
                          <BookCover book={book} />
                        </button>

                        <div className="flex flex-1 min-w-0 flex-col justify-between">
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-semibold text-cobalt truncate">
                                {book.category} · {book.pages} p.
                              </span>
                              <button
                                type="button"
                                aria-label={
                                  isFav
                                    ? `Retirer ${book.title} des favoris`
                                    : `Ajouter ${book.title} aux favoris`
                                }
                                onClick={() => handleToggleFavorite(book.id)}
                                className={`cursor-pointer inline-flex h-7 w-7 -mr-1 items-center justify-center rounded-full shrink-0 transition-colors ${
                                  isFav
                                    ? 'text-indigo-cta bg-cobalt-soft'
                                    : 'text-ink-subtle hover:text-navy hover:bg-paper'
                                }`}
                              >
                                <Heart
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.9}
                                  fill={isFav ? 'currentColor' : 'none'}
                                />
                              </button>
                            </div>

                            <button
                              type="button"
                              onClick={() => setSelectedBook(book)}
                              className="cursor-pointer text-left font-editorial text-[17px] min-[380px]:text-[19px] font-extrabold leading-[1.12] text-navy line-clamp-2 break-words"
                            >
                              {book.title}
                            </button>
                            <p className="mt-0.5 text-[11px] font-medium text-ink-muted truncate">
                              {book.author}
                            </p>
                          </div>

                          <div className="mt-2 space-y-1.5">
                            <div className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums border-t border-line/70 pt-1.5">
                              <span className="text-[16px] font-extrabold text-navy leading-none">
                                {formatMoney(book.priceCdf, 'CDF')}
                              </span>
                              <span className="text-[10px] font-medium text-ink-subtle">
                                ≈ {formatMoney(usdApprox, 'USD')}
                              </span>
                            </div>

                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleAddToCart(book)}
                                className={`flex-1 inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg px-2 py-2 text-[11px] font-semibold transition-all duration-150 active:scale-[0.97] min-h-[36px] leading-none shadow-xs ${
                                  justAdded
                                    ? 'bg-success text-white animate-btn-pop'
                                    : isInCart
                                      ? 'border border-success-border bg-success-soft text-success'
                                      : 'bg-cobalt text-white hover:bg-cobalt-hover'
                                }`}
                              >
                                {justAdded ? (
                                  <>
                                    <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                                    <span>Ajouté</span>
                                  </>
                                ) : isInCart ? (
                                  <>
                                    <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
                                    <span>Au panier</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
                                    <span>Ajouter</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => setSelectedBook(book)}
                                className="cursor-pointer rounded-lg border border-line bg-paper px-2.5 py-2 text-[11px] font-semibold text-navy hover:border-cobalt-border active:scale-[0.97] transition-colors min-h-[36px] shrink-0"
                              >
                                Fiche
                              </button>
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {/* Compact 2x2 Reassurance Strip */}
              <div className="rounded-xl border border-line bg-surface px-2.5 py-2 shadow-[0_2px_8px_rgba(11,30,120,0.03)]">
                <ul className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[10px] min-[380px]:text-[11px] font-medium text-ink-muted">
                  <li className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                    <span className="truncate">CDF &amp; USD Mobile</span>
                  </li>
                  <li className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                    <span className="truncate">Autorisation intégrée</span>
                  </li>
                  <li className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                    <span className="truncate">PDF nominatif protégé</span>
                  </li>
                  <li className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                    <span className="truncate">Délai 20 min garanti</span>
                  </li>
                </ul>
              </div>
            </div>

            {/* ============ DESKTOP / TABLET VIEW (md+) ============ */}
            <div className="hidden md:block">
              {/* Hero Banner — Screen 1 reference alignment */}
              <section className="mx-auto max-w-[1280px] px-6 lg:px-8 pt-6 lg:pt-8">
                <div className="relative overflow-hidden rounded-2xl border border-line bg-navy shadow-[0_8px_28px_rgba(11,30,120,0.14)]">
                  <img
                    src={heroLibrairieImg}
                    alt="Librairie Kœur — livres numériques et littérature francophone"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 h-full w-full object-cover object-center opacity-60"
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-gradient-to-r from-[#07134e]/95 via-[#0b1e78]/82 to-[#0b1e78]/35"
                  />
                  <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 items-center gap-5 lg:gap-8 px-8 py-8 lg:px-10 lg:py-10">
                    <div className="lg:col-span-7 text-white min-w-0">
                      <p className="font-tagline italic text-lg lg:text-xl text-[#fde047] tracking-wide">
                        Lire · Apprendre · Réussir
                      </p>
                      <h1 className="mt-2 font-editorial text-[clamp(1.85rem,4vw,3rem)] font-extrabold leading-[1.08] tracking-[-0.02em] text-white balance-text">
                        Découvrez notre collection
                      </h1>
                      <p className="mt-2.5 max-w-[48ch] text-[15px] leading-[1.6] text-white/90">
                        Livres numériques PDF en République démocratique du Congo. Payez par Mobile
                        Money en CDF ou USD avec autorisation directe dans l&apos;application et
                        téléchargement sécurisé après vérification.
                      </p>
                      <div className="mt-5 flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            document
                              .getElementById('catalogue-section')
                              ?.scrollIntoView({ behavior: 'smooth' })
                          }
                          className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-cta px-5 py-3 text-sm font-semibold text-white transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.97] min-h-[44px] shadow-md border border-white/15"
                        >
                          <span>Explorer le catalogue</span>
                          <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setCartOpen(true)}
                          className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/15 backdrop-blur-xs border border-white/30 px-4 py-3 text-sm font-semibold text-white transition-all duration-150 hover:bg-white/25 active:scale-[0.97] whitespace-nowrap min-h-[44px] ${
                            cartPulse ? 'animate-cart-bump' : ''
                          }`}
                        >
                          <ShoppingBag className="h-4 w-4 shrink-0" strokeWidth={1.9} aria-hidden="true" />
                          <span>Panier ({cartCount})</span>
                        </button>
                        <PWAInstallButton />
                      </div>
                    </div>

                    {/* Right reassurance card echoing mockup header card */}
                    <div className="lg:col-span-5 lg:justify-self-end w-full lg:max-w-[340px]">
                      <div className="rounded-2xl bg-[#271570]/90 backdrop-blur-xs border border-white/20 p-5 text-white shadow-lg">
                        <p className="text-xs font-bold tracking-wide text-[#fde047] uppercase mb-3">
                          Votre librairie numérique en RDC
                        </p>
                        <ul className="grid grid-cols-2 lg:grid-cols-1 gap-2.5 text-[13px] font-medium text-white/95">
                          <li className="flex items-center gap-2.5">
                            <CheckCircle2 className="h-4 w-4 text-[#86efac] shrink-0" aria-hidden="true" />
                            <span>Paiement Mobile Money (CDF &amp; USD)</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <CheckCircle2 className="h-4 w-4 text-[#86efac] shrink-0" aria-hidden="true" />
                            <span>Autorisation directe dans l&apos;application</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <CheckCircle2 className="h-4 w-4 text-[#86efac] shrink-0" aria-hidden="true" />
                            <span>Téléchargement PDF protégé</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <CheckCircle2 className="h-4 w-4 text-[#86efac] shrink-0" aria-hidden="true" />
                            <span>Rapports quotidiens automatiques</span>
                          </li>
                        </ul>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              {/* Category Icon Strip */}
              <section
                aria-label="Catégories du catalogue"
                className="mx-auto max-w-[1280px] px-6 lg:px-8 pt-6"
              >
                <div className="flex gap-2.5 overflow-x-auto pb-2">
                  {([...CATEGORIES, 'Favoris'] as ActiveFilter[]).map((cat) => {
                    const Icon = getCategoryIcon(cat);
                    const active = activeFilter === cat;
                    const label = cat === 'Favoris' ? `Favoris (${favorites.length})` : cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setActiveFilter(cat);
                          document
                            .getElementById('catalogue-section')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        className={`group shrink-0 cursor-pointer flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2.5 min-w-[92px] min-h-[68px] transition-colors active:scale-[0.97] ${
                          active
                            ? 'border-navy bg-navy text-white shadow-sm'
                            : 'border-line bg-surface text-navy hover:border-cobalt-border hover:bg-cobalt-soft/60'
                        }`}
                      >
                        <span
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                            active
                              ? 'bg-white/15 text-white'
                              : 'bg-cobalt-soft text-cobalt group-hover:bg-cobalt group-hover:text-white'
                          }`}
                        >
                          <Icon
                            className="h-4 w-4"
                            strokeWidth={1.9}
                            fill={cat === 'Favoris' && active ? 'currentColor' : 'none'}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="text-[11px] font-semibold leading-tight whitespace-nowrap">
                          {label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Catalog Section */}
              <section
                id="catalogue-section"
                className="mx-auto max-w-[1280px] px-6 lg:px-8 py-8 lg:py-10 scroll-mt-16"
              >
                <div className="flex flex-row items-center justify-between gap-4 pb-5 border-b border-line">
                  <div className="min-w-0">
                    <h2 className="font-editorial text-2xl sm:text-3xl font-bold text-navy leading-tight">
                      Catalogue numérique PDF
                    </h2>
                    <p className="mt-0.5 text-sm text-ink-muted tabular-nums">
                      {filteredBooks.length} ouvrage(s) · Prix affichés en CDF puis en USD
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <div className="relative w-[250px] lg:w-[280px]">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                        strokeWidth={1.85}
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Rechercher un livre, auteur..."
                        className="w-full rounded-xl border border-line bg-surface pl-9 pr-9 py-2.5 text-sm text-ink placeholder:text-ink-subtle focus:border-cobalt focus:outline-none min-h-[44px] shadow-xs"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          aria-label="Effacer la recherche"
                          onClick={() => setSearchQuery('')}
                          className="cursor-pointer absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-subtle hover:text-navy"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label="Trier le catalogue"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="cursor-pointer rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm font-medium text-navy focus:border-cobalt focus:outline-none min-h-[44px] shadow-xs"
                    >
                      <option value="selection">Trier : Sélection</option>
                      <option value="price_asc">Prix croissant</option>
                      <option value="price_desc">Prix décroissant</option>
                      <option value="newest">Plus récents</option>
                    </select>
                  </div>
                </div>

                {isFiltered ? (
                  filteredBooks.length === 0 ? (
                    <div className="mt-8 rounded-2xl border border-line bg-surface px-6 py-16 text-center shadow-[0_2px_8px_rgba(11,30,120,0.04)]">
                      <p className="font-editorial text-2xl font-bold text-navy">
                        Aucun résultat trouvé
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveFilter('Tout');
                          setSearchQuery('');
                          setSortBy('selection');
                        }}
                        className="mt-4 cursor-pointer rounded-xl bg-cobalt px-5 py-2.5 text-sm font-semibold text-white hover:bg-cobalt-hover min-h-[44px]"
                      >
                        Réinitialiser les filtres
                      </button>
                    </div>
                  ) : (
                    <div className="mt-7 grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                      {filteredBooks.map((book) => renderBookCard(book))}
                    </div>
                  )
                ) : (
                  <div className="space-y-12">
                    <div className="pt-7">
                      <div className="mb-5 flex items-baseline justify-between gap-4">
                        <h3 className="font-editorial text-2xl font-bold text-navy">
                          Nos livres populaires
                        </h3>
                        <span className="text-xs font-medium text-ink-subtle">
                          Éditions PDF officielles &amp; sélection
                        </span>
                      </div>
                      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                        {featuredBooks.map((book) => renderBookCard(book))}
                      </div>
                    </div>
                    {catalogBooks.length > 0 && (
                      <div className="border-t border-line pt-10">
                        <div className="mb-5 flex items-baseline justify-between gap-4">
                          <h3 className="font-editorial text-2xl font-bold text-navy">
                            Autres titres numériques
                          </h3>
                          <span className="text-xs font-medium text-ink-subtle">
                            Romans, essais, poésie &amp; jeunesse
                          </span>
                        </div>
                        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                          {catalogBooks.map((book) => renderBookCard(book, true))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </main>

      <footer className="hidden md:block border-t border-line bg-surface">
        <div className="h-1 w-full bg-gradient-to-r from-navy via-indigo-cta to-cobalt" aria-hidden="true" />
        <div className="mx-auto max-w-[1280px] px-6 lg:px-8 py-9 flex flex-row items-center justify-between gap-6 text-xs text-ink-subtle">
          <div className="flex items-start gap-3">
            <BrandMark className="h-8 w-8 sm:h-9 sm:w-9 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <span className="font-editorial text-lg font-extrabold text-navy block leading-tight">
                Librairie Kœur
              </span>
              <p className="font-tagline italic text-sm text-indigo-cta mt-0.5">
                Librairie Kœur… Votre savoir, notre priorité !
              </p>
              <p className="mt-1 text-[11px] text-ink-subtle">
                Vente sécurisée de livres numériques PDF en RDC
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 font-medium">
            <button
              type="button"
              onClick={() => setActivePage('store')}
              className="cursor-pointer hover:text-navy transition-colors min-h-[36px]"
            >
              Catalogue
            </button>
            <button
              type="button"
              onClick={() => {
                if (fbUser) {
                  setActivePage('orders');
                } else {
                  setAuthReason('Connectez-vous avec Google pour consulter vos commandes.');
                  setAuthOpen(true);
                }
              }}
              className="cursor-pointer hover:text-navy transition-colors min-h-[36px]"
            >
              Mes commandes
            </button>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="cursor-pointer hover:text-navy transition-colors min-h-[36px]"
            >
              Panier ({cartCount})
            </button>
            <span className="text-ink-subtle">© {new Date().getFullYear()} Librairie Kœur</span>
          </div>
        </div>
      </footer>

      {/* Compact mobile bottom navigation bar (52px + safe-area inset) */}
      <nav
        aria-label="Navigation rapide mobile"
        className={`md:hidden fixed inset-x-0 bottom-0 z-40 h-[calc(3.25rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] border-t border-line bg-surface/95 backdrop-blur-xs shadow-[0_-4px_14px_rgba(11,30,120,0.06)] grid ${
          isAdmin ? 'grid-cols-4' : 'grid-cols-3'
        }`}
      >
        <button
          type="button"
          onClick={() => setActivePage('store')}
          className={`cursor-pointer flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-all duration-150 active:scale-[0.94] min-h-[48px] ${
            activePage === 'store' ? 'text-cobalt' : 'text-ink-subtle hover:text-navy'
          }`}
        >
          <Home className="h-4.5 w-4.5" strokeWidth={activePage === 'store' ? 2.2 : 1.8} aria-hidden="true" />
          <span>Accueil</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!fbUser) {
              setAuthReason('Connectez-vous avec Google pour consulter vos commandes.');
              setAuthOpen(true);
              return;
            }
            setActivePage('orders');
          }}
          className={`cursor-pointer flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-all duration-150 active:scale-[0.94] min-h-[48px] ${
            activePage === 'orders' || activePage === 'payment'
              ? 'text-cobalt'
              : 'text-ink-subtle hover:text-navy'
          }`}
        >
          <ClipboardList
            className="h-4.5 w-4.5"
            strokeWidth={activePage === 'orders' || activePage === 'payment' ? 2.2 : 1.8}
            aria-hidden="true"
          />
          <span>Commandes</span>
        </button>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActivePage('admin')}
            className={`cursor-pointer flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-all duration-150 active:scale-[0.94] min-h-[48px] ${
              activePage === 'admin' ? 'text-cobalt' : 'text-ink-subtle hover:text-navy'
            }`}
          >
            <ShieldCheck
              className="h-4.5 w-4.5"
              strokeWidth={activePage === 'admin' ? 2.2 : 1.8}
              aria-hidden="true"
            />
            <span>Admin</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setCartOpen(true)}
          className="cursor-pointer relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold text-ink-subtle hover:text-navy transition-all duration-150 active:scale-[0.94] min-h-[48px]"
        >
          <span className="relative inline-flex">
            <ShoppingBag className="h-4.5 w-4.5" strokeWidth={1.8} aria-hidden="true" />
            {cartCount > 0 && (
              <span
                className={`absolute -top-1.5 -right-2 inline-flex min-w-[16px] h-4 items-center justify-center rounded-full bg-indigo-cta px-1 text-[10px] font-bold text-white tabular-nums ${
                  cartPulse ? 'animate-cart-bump' : ''
                }`}
              >
                {cartCount}
              </span>
            )}
          </span>
          <span>Panier</span>
        </button>
      </nav>

      <BookDetailModal
        book={selectedBook}
        usdToCdfRate={config.usdToCdfRate}
        isFavorite={selectedBook ? favorites.includes(selectedBook.id) : false}
        isInCart={selectedBook ? cart.some((item) => item.bookId === selectedBook.id) : false}
        onClose={() => setSelectedBook(null)}
        onToggleFavorite={handleToggleFavorite}
        onAddToCart={handleAddToCart}
      />

      <CartDrawer
        open={cartOpen}
        items={cart}
        books={BOOKS}
        config={config}
        isAuthenticated={Boolean(fbUser)}
        userProfile={userProfile}
        onClose={() => setCartOpen(false)}
        onRequireAuth={(msg) => {
          setAuthReason(msg);
          setAuthOpen(true);
        }}
        onRemoveItem={handleRemoveItem}
        onCreateLockedOrder={handleCreateLockedOrder}
      />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={() => showToast('Connexion réussie. Votre panier est conservé.')}
        reasonMessage={authReason}
      />

      <OfflineIndicator />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="animate-toast-enter fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-5 left-1/2 z-[70] -translate-x-1/2 w-[calc(100%-2rem)] sm:w-auto max-w-md rounded-xl bg-navy px-4 py-2.5 text-center text-xs font-semibold text-white shadow-lg leading-snug break-words"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
