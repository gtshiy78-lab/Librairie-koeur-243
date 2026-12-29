import { Menu, ShoppingBag, X } from 'lucide-react';
import { useState } from 'react';
import { BrandMark } from './BrandMark';

export type ActivePage = 'store' | 'orders' | 'payment' | 'admin';

interface HeaderProps {
  activePage: ActivePage;
  cartCount: number;
  cartPulse?: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  onNavigate: (page: ActivePage) => void;
  onOpenCart: () => void;
  onOpenAuth: () => void;
  onSignOut: () => void;
}

export function Header({
  activePage,
  cartCount,
  cartPulse = false,
  isAuthenticated,
  isAdmin,
  onNavigate,
  onOpenCart,
  onOpenAuth,
  onSignOut,
}: HeaderProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleNav = (page: ActivePage) => {
    setMobileMenuOpen(false);
    onNavigate(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-surface/95 backdrop-blur-sm pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-12 md:h-16 max-w-[1280px] items-center justify-between gap-2 sm:gap-4 lg:gap-8 px-2.5 sm:px-6 lg:px-8">
        {/* Zone 1: Brand lockup (one line, clean) */}
        <a
          href="#accueil"
          onClick={(e) => {
            e.preventDefault();
            handleNav('store');
          }}
          className="inline-flex min-w-0 items-center gap-1.5 sm:gap-2.5 text-[15px] min-[380px]:text-[17px] sm:text-[20px] lg:text-[21px] font-extrabold tracking-[-0.03em] text-navy whitespace-nowrap shrink focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          <BrandMark className="h-5 w-5 sm:h-7 sm:w-7 shrink-0" />
          <span className="truncate">Librairie Kœur</span>
        </a>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Navigation principale"
          className="hidden md:flex items-center md:gap-4 lg:gap-7 md:text-[13px] lg:text-sm font-medium text-ink-muted"
        >
          <button
            type="button"
            onClick={() => handleNav('store')}
            className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-navy ${
              activePage === 'store'
                ? 'text-navy font-semibold underline underline-offset-4 decoration-2 decoration-cobalt'
                : 'hover:underline underline-offset-4 decoration-cobalt'
            }`}
          >
            Catalogue
          </button>

          <button
            type="button"
            onClick={() => (isAuthenticated ? handleNav('orders') : onOpenAuth())}
            className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-navy ${
              activePage === 'orders'
                ? 'text-navy font-semibold underline underline-offset-4 decoration-2 decoration-cobalt'
                : 'hover:underline underline-offset-4 decoration-cobalt'
            }`}
          >
            Mes commandes
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => handleNav('admin')}
              className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-navy ${
                activePage === 'admin'
                  ? 'text-navy font-semibold underline underline-offset-4 decoration-2 decoration-cobalt'
                  : 'hover:underline underline-offset-4 decoration-cobalt'
              }`}
            >
              Administration
            </button>
          )}

          {isAuthenticated ? (
            <button
              type="button"
              onClick={onSignOut}
              className="cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-navy hover:underline underline-offset-4 decoration-cobalt"
            >
              Déconnexion
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-navy hover:underline underline-offset-4 decoration-cobalt"
            >
              Connexion
            </button>
          )}
        </nav>

        {/* Zone 3: Single primary action (+ compact mobile menu toggle) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCart}
            className={`inline-flex cursor-pointer items-center gap-1 sm:gap-2 rounded-lg bg-indigo-cta px-2.5 min-[380px]:px-3 sm:px-4 py-1.5 sm:py-2 text-[11px] sm:text-sm font-semibold text-white whitespace-nowrap shrink-0 transition-all duration-150 hover:bg-indigo-cta-hover active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 tabular-nums min-h-[34px] md:min-h-[42px] ${
              cartPulse ? 'animate-cart-bump' : ''
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>
              {cartCount > 0 ? (
                `Panier (${cartCount})`
              ) : (
                <>
                  <span className="min-[410px]:hidden">Panier</span>
                  <span className="hidden min-[410px]:inline">Mon panier</span>
                </>
              )}
            </span>
          </button>

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="inline-flex md:hidden cursor-pointer h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-navy transition-colors hover:border-line-strong active:scale-[0.95]"
          >
            {mobileMenuOpen ? (
              <X className="h-4.5 w-4.5" strokeWidth={1.85} />
            ) : (
              <Menu className="h-4.5 w-4.5" strokeWidth={1.85} />
            )}
          </button>
        </div>
      </div>

      {/* Mobile navigation dropdown */}
      {mobileMenuOpen && (
        <nav
          aria-label="Navigation mobile"
          className="md:hidden border-t border-line bg-surface px-4 sm:px-6 py-2 shadow-sm"
        >
          <div className="flex flex-col divide-y divide-line">
            <button
              type="button"
              onClick={() => handleNav('store')}
              className={`py-3 text-left text-sm min-h-[48px] transition-colors ${
                activePage === 'store' ? 'font-semibold text-cobalt' : 'font-medium text-ink'
              }`}
            >
              Catalogue
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                if (isAuthenticated) handleNav('orders');
                else onOpenAuth();
              }}
              className={`py-3 text-left text-sm min-h-[48px] transition-colors ${
                activePage === 'orders' ? 'font-semibold text-cobalt' : 'font-medium text-ink'
              }`}
            >
              Mes commandes
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => handleNav('admin')}
                className={`py-3 text-left text-sm min-h-[48px] transition-colors ${
                  activePage === 'admin' ? 'font-semibold text-cobalt' : 'font-medium text-ink'
                }`}
              >
                Administration
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                if (isAuthenticated) onSignOut();
                else onOpenAuth();
              }}
              className="py-3 text-left text-sm font-medium text-ink min-h-[48px]"
            >
              {isAuthenticated ? 'Déconnexion' : 'Connexion'}
            </button>
          </div>
        </nav>
      )}
    </header>
  );
}

