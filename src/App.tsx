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
import { ArrowRight, Heart, Plus, Search, ShoppingBag, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal } from './components/AuthModal';
import { BookCover } from './components/BookCover';
import { BookDetailModal } from './components/BookDetailModal';
import { CartDrawer } from './components/CartDrawer';
import { ActivePage, Header } from './components/Header';
import { OrdersPanel } from './components/OrdersPanel';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { BOOKS, CATEGORIES, STORE_MEDIA } from './data/books';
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
  convertUsdToCdf,
  formatMoney,
  generateSixDigitCode,
  sanitizeDocId,
  sha256Hex,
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

  const [cart, setCart] = useState<CartItem[]>(() => readStorage(STORAGE_KEYS.cart, []));
  const [favorites, setFavorites] = useState<string[]>(() =>
    readStorage(STORAGE_KEYS.favorites, []),
  );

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
              displayName: (user.displayName || user.email?.split('@')[0] || 'Client').slice(0, 120),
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

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart],
  );

  const handleAddToCart = (book: Book) => {
    setCart((prev) => {
      const idx = prev.findIndex((item) => item.bookId === book.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [
        ...prev,
        { bookId: book.id, edition: 'Broché', quantity: 1, unitPriceUsd: book.priceUsd },
      ];
    });
    showToast(`« ${book.title} » ajouté au panier`);
  };

  const handleUpdateQuantity = (
    bookId: string,
    edition: CartItem['edition'],
    delta: number,
  ) => {
    setCart((prev) =>
      prev
        .map((item) =>
          item.bookId === bookId && item.edition === edition
            ? { ...item, quantity: item.quantity + delta }
            : item,
        )
        .filter((item) => item.quantity > 0),
    );
  };

  const handleRemoveItem = (bookId: string, edition: CartItem['edition']) => {
    setCart((prev) =>
      prev.filter((item) => !(item.bookId === bookId && item.edition === edition)),
    );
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

  const dispatchClientSms = async (payload: {
    eventType: 'payment_instructions_sms' | 'validation_code_sms';
    orderId: string;
    recipientPhone: string;
    message: string;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return 'queued';
      const res = await fetch('/api/macrodroid/dispatch-client-sms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { status?: string };
      return data.status || 'queued';
    } catch {
      return 'queued';
    }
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
    const expiresAtMs = Date.now() + config.paymentWindowMinutes * 60 * 1000;

    const orderPayload: OrderRecord = {
      id: orderId,
      userId: fbUser.uid,
      userEmail: fbUser.email || 'client@librairiekoeur.cd',
      userName: (userProfile?.displayName || fbUser.displayName || 'Client').slice(0, 120),
      currency: params.currency,
      subtotal: params.subtotal,
      creditApplied: params.creditApplied,
      amountDue: params.amountDue,
      payerPhone: params.payerPhone,
      ...(params.currency === 'USD' && params.payerName
        ? { payerName: params.payerName }
        : {}),
      beneficiaryName: config.beneficiaryName,
      beneficiaryPhone: config.beneficiaryPhone,
      status: 'pending_payment',
      expiresAtMs,
      items: params.items,
      codeValidated: false,
      surplusAmount: 0,
      surplusChoice: 'none',
      transferFee: 0,
      netRefundAmount: 0,
      refundStatus: 'none',
      smsInstructionsStatus: 'queued',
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

    // Lock order and clear cart immediately
    setCart([]);

    // Dispatch Macro 1: payment_instructions_sms
    const smsText = `Librairie Koeur — Commande ${orderId}. Montant exact : ${formatMoney(params.amountDue, params.currency)}. Envoyez au ${config.beneficiaryPhone} (${config.beneficiaryName}) sous ${config.paymentWindowMinutes} min.`;
    void dispatchClientSms({
      eventType: 'payment_instructions_sms',
      orderId,
      recipientPhone: params.payerPhone,
      message: smsText,
    });

    showToast(`Commande ${orderId} créée et verrouillée`);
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

      const code = generateSixDigitCode();
      const codeHash = await sha256Hex(code);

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

      await setDoc(doc(db, 'order_secrets', params.order.id), {
        orderId: params.order.id,
        code,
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

      const smsStatus = await dispatchClientSms({
        eventType: 'validation_code_sms',
        orderId: params.order.id,
        recipientPhone: params.order.payerPhone,
        message: `Librairie Koeur — Paiement confirmé (${params.order.id}). Votre code unique à 6 chiffres : ${code}.`,
      });

      await updateDoc(doc(db, 'orders', params.order.id), {
        status: 'confirmed',
        transactionRef: cleanRef,
        amountReceived: params.amountReceived,
        validationCodeHash: codeHash,
        surplusAmount: surplus,
        transferFee: fee,
        netRefundAmount: netRefund,
        smsCodeStatus: smsStatus,
        updatedAt: serverTimestamp(),
      });

      showToast(`Commande ${params.order.id} confirmée · Code généré : ${code}`);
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
    if (sortBy === 'price_asc') return [...list].sort((a, b) => a.priceUsd - b.priceUsd);
    if (sortBy === 'price_desc') return [...list].sort((a, b) => b.priceUsd - a.priceUsd);
    if (sortBy === 'newest') return [...list].sort((a, b) => b.year - a.year);
    return list;
  }, [activeFilter, searchQuery, sortBy, favorites]);

  const featuredBooks = useMemo(() => BOOKS.filter((b) => b.featured), []);
  const catalogBooks = useMemo(() => BOOKS.filter((b) => !b.featured), []);
  const isFiltered = activeFilter !== 'Tout' || searchQuery.trim().length > 0 || sortBy !== 'selection';

  const renderBookCard = (book: Book, preferJacket = false) => {
    const isFav = favorites.includes(book.id);
    return (
      <article key={book.id} className="group flex h-full flex-col">
        <button
          type="button"
          onClick={() => setSelectedBook(book)}
          className="cursor-pointer block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          <BookCover book={book} preferJacket={preferJacket} />
        </button>

        <div className="mt-4 flex flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 text-xs text-ink-subtle">
            <span className="truncate">{book.category} · PDF</span>
            <button
              type="button"
              aria-label={isFav ? `Retirer ${book.title} des favoris` : `Ajouter ${book.title} aux favoris`}
              onClick={() => handleToggleFavorite(book.id)}
              className={`cursor-pointer p-1 transition-colors shrink-0 ${
                isFav ? 'text-cobalt' : 'text-ink-subtle hover:text-ink'
              }`}
            >
              <Heart className="h-4 w-4" strokeWidth={1.6} fill={isFav ? 'currentColor' : 'none'} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSelectedBook(book)}
            className="mt-1 cursor-pointer text-left font-editorial text-[21px] font-semibold leading-[1.16] text-ink transition-colors group-hover:text-cobalt"
          >
            {book.title}
          </button>

          <p className="mt-1 text-sm text-ink-muted">{book.author}</p>

          <div className="mt-auto flex items-center justify-between gap-3 border-t border-line/80 pt-4">
            <div className="tabular-nums">
              <div className="text-[15px] font-semibold text-ink">
                {formatMoney(book.priceUsd, 'USD')}
              </div>
              <div className="text-[11px] text-ink-subtle">
                {formatMoney(convertUsdToCdf(book.priceUsd, config.usdToCdfRate), 'CDF')}
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleAddToCart(book)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-cobalt hover:text-cobalt whitespace-nowrap shrink-0 min-h-[34px]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>Ajouter</span>
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div id="accueil" className="min-h-screen bg-paper text-ink flex flex-col">
      <Header
        activePage={activePage}
        cartCount={cartCount}
        isAuthenticated={Boolean(fbUser)}
        isAdmin={isAdmin}
        onNavigate={setActivePage}
        onOpenCart={() => setCartOpen(true)}
        onOpenAuth={() => {
          setAuthReason(undefined);
          setAuthOpen(true);
        }}
        onSignOut={() => void handleSignOut()}
      />

      <main className="flex-1">
        {activePage === 'orders' && (
          <OrdersPanel
            orders={myOrders}
            books={BOOKS}
            profile={userProfile}
            onValidateCode={handleValidateCode}
            onChooseSurplus={handleChooseSurplus}
            onExpireOrder={handleExpireOrder}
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
            {/* Hero Section */}
            <section className="border-b border-line bg-surface">
              <div className="mx-auto grid max-w-[1280px] grid-cols-1 lg:grid-cols-12 items-stretch gap-8 lg:gap-12 px-5 sm:px-8 py-10 sm:py-14 lg:py-16">
                <div className="lg:col-span-5 flex flex-col justify-center">
                  <p className="text-xs font-medium text-ink-muted tracking-[0.04em]">
                    République démocratique du Congo · Livres numériques PDF
                  </p>

                  <h1 className="mt-4 font-editorial text-[clamp(2.5rem,4.4vw,3.85rem)] font-semibold leading-[1.04] tracking-[-0.02em] text-ink balance-text">
                    Découvrez, payez par Mobile Money et lisez immédiatement.
                  </h1>

                  <p className="mt-5 max-w-[46ch] text-[15px] sm:text-base leading-[1.68] text-ink-muted">
                    Romans, essais, poésie et beaux-livres au format PDF nominatif. Paiement
                    sécurisé en USD ou CDF, code de validation à 6 chiffres et téléchargement
                    protégé depuis votre espace client.
                  </p>

                  <div className="mt-8 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        document
                          .getElementById('catalogue-section')
                          ?.scrollIntoView({ behavior: 'smooth' })
                      }
                      className="inline-flex cursor-pointer items-center gap-2 rounded-sm bg-ink px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-cobalt whitespace-nowrap min-h-[44px]"
                    >
                      <span>Explorer le catalogue</span>
                      <ArrowRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      disabled={cartCount === 0}
                      onClick={() => setCartOpen(true)}
                      className="inline-flex cursor-pointer items-center gap-2 rounded-sm border border-line bg-surface px-5 py-3 text-sm font-medium text-ink transition-colors hover:border-cobalt disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap min-h-[44px]"
                    >
                      <ShoppingBag className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      <span>Acheter ({cartCount})</span>
                    </button>

                    <PWAInstallButton />
                  </div>
                </div>

                <div className="lg:col-span-7">
                  <div className="relative aspect-[16/10] lg:aspect-auto lg:h-full lg:min-h-[420px] w-full overflow-hidden border border-line bg-mat">
                    <img
                      src={STORE_MEDIA.hero}
                      alt="Librairie Kœur — livres numériques et littérature francophone"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Catalog Section */}
            <section
              id="catalogue-section"
              className="mx-auto max-w-[1280px] px-5 sm:px-8 py-14 sm:py-20 scroll-mt-16"
            >
              <div className="flex flex-col gap-5 border-b border-line pb-6">
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                  <div>
                    <h2 className="font-editorial text-3xl sm:text-4xl font-semibold text-ink">
                      Catalogue numérique PDF
                    </h2>
                    <p className="mt-1.5 text-sm text-ink-muted tabular-nums">
                      {filteredBooks.length} ouvrage(s) · Prix affichés en USD et CDF
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                    <div className="relative min-w-[230px]">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Rechercher un titre, auteur..."
                        className="w-full rounded-sm border border-line bg-surface pl-9 pr-8 py-2 text-sm text-ink focus:border-cobalt focus:outline-none min-h-[40px]"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          aria-label="Effacer la recherche"
                          onClick={() => setSearchQuery('')}
                          className="cursor-pointer absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-subtle hover:text-ink"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label="Trier le catalogue"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="cursor-pointer rounded-sm border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-cobalt focus:outline-none min-h-[40px]"
                    >
                      <option value="selection">Trier : Sélection</option>
                      <option value="price_asc">Prix croissant</option>
                      <option value="price_desc">Prix décroissant</option>
                      <option value="newest">Plus récents</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {CATEGORIES.map((category) => (
                    <button
                      key={category}
                      type="button"
                      onClick={() => setActiveFilter(category)}
                      className={`cursor-pointer rounded-sm px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap min-h-[36px] ${
                        activeFilter === category
                          ? 'bg-ink text-white'
                          : 'border border-line bg-surface text-ink-muted hover:text-ink'
                      }`}
                    >
                      {category}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setActiveFilter('Favoris')}
                    className={`cursor-pointer rounded-sm px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap min-h-[36px] tabular-nums ${
                      activeFilter === 'Favoris'
                        ? 'bg-cobalt text-white'
                        : 'border border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    Favoris ({favorites.length})
                  </button>
                </div>
              </div>

              {isFiltered ? (
                filteredBooks.length === 0 ? (
                  <div className="py-20 text-center">
                    <p className="font-editorial text-2xl font-semibold text-ink">
                      Aucun résultat trouvé
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveFilter('Tout');
                        setSearchQuery('');
                        setSortBy('selection');
                      }}
                      className="mt-4 cursor-pointer rounded-sm border border-line bg-surface px-5 py-2.5 text-sm font-medium text-ink hover:border-ink"
                    >
                      Réinitialiser les filtres
                    </button>
                  </div>
                ) : (
                  <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-12">
                    {filteredBooks.map((book) => renderBookCard(book))}
                  </div>
                )
              ) : (
                <div className="space-y-16">
                  <div className="pt-10">
                    <div className="mb-7 flex items-baseline justify-between gap-4">
                      <h3 className="font-editorial text-2xl sm:text-[28px] font-semibold text-ink">
                        Sélection du moment
                      </h3>
                      <span className="text-xs text-ink-subtle">Éditions PDF illustrées</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-12">
                      {featuredBooks.map((book) => renderBookCard(book))}
                    </div>
                  </div>

                  <div className="border-t border-line pt-14">
                    <div className="mb-7 flex items-baseline justify-between gap-4">
                      <h3 className="font-editorial text-2xl sm:text-[28px] font-semibold text-ink">
                        Autres titres numériques
                      </h3>
                      <span className="text-xs text-ink-subtle">Romans, essais, poésie & jeunesse</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-12">
                      {catalogBooks.map((book) => renderBookCard(book, true))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </main>

      <footer className="border-t border-line bg-surface">
        <div className="mx-auto max-w-[1280px] px-5 sm:px-8 py-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-ink-subtle">
          <div>
            <span className="font-editorial text-xl font-semibold text-ink">Librairie Kœur</span>
            <p className="mt-1">
              Vente sécurisée de livres numériques PDF en République démocratique du Congo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={() => setActivePage('store')}
              className="cursor-pointer hover:text-ink"
            >
              Catalogue
            </button>
            <button
              type="button"
              onClick={() => (fbUser ? setActivePage('orders') : setAuthOpen(true))}
              className="cursor-pointer hover:text-ink"
            >
              Mes commandes
            </button>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="cursor-pointer hover:text-ink"
            >
              Consulter mon panier ({cartCount})
            </button>
            <span>© {new Date().getFullYear()} Librairie Kœur</span>
          </div>
        </div>
      </footer>

      <BookDetailModal
        book={selectedBook}
        usdToCdfRate={config.usdToCdfRate}
        isFavorite={selectedBook ? favorites.includes(selectedBook.id) : false}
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
        onUpdateQuantity={handleUpdateQuantity}
        onRemoveItem={handleRemoveItem}
        onCreateLockedOrder={handleCreateLockedOrder}
        onGoToOrders={() => setActivePage('orders')}
        onExpireOrder={handleExpireOrder}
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
          className="animate-toast-enter fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-sm bg-ink px-4 py-2.5 text-xs font-medium text-white shadow-lg whitespace-nowrap"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
