import { Menu, ShoppingBag, X } from 'lucide-react';
import { useState } from 'react';

export type ActivePage = 'store' | 'orders' | 'admin';

interface HeaderProps {
  activePage: ActivePage;
  cartCount: number;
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
    <header className="sticky top-0 z-40 border-b border-line bg-paper/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-5 sm:px-8">
        {/* Zone 1: Brand wordmark (one line, clean) */}
        <a
          href="#accueil"
          onClick={(e) => {
            e.preventDefault();
            handleNav('store');
          }}
          className="font-editorial text-[22px] sm:text-2xl font-semibold tracking-[-0.02em] text-ink whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Librairie Kœur
        </a>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Navigation principale"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-ink-muted"
        >
          <button
            type="button"
            onClick={() => handleNav('store')}
            className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-ink ${
              activePage === 'store'
                ? 'text-ink underline underline-offset-4 decoration-cobalt'
                : 'hover:underline underline-offset-4 decoration-cobalt'
            }`}
          >
            Catalogue
          </button>

          <button
            type="button"
            onClick={() => (isAuthenticated ? handleNav('orders') : onOpenAuth())}
            className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-ink ${
              activePage === 'orders'
                ? 'text-ink underline underline-offset-4 decoration-cobalt'
                : 'hover:underline underline-offset-4 decoration-cobalt'
            }`}
          >
            Mes commandes
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => handleNav('admin')}
              className={`cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-ink ${
                activePage === 'admin'
                  ? 'text-ink underline underline-offset-4 decoration-cobalt'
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
              className="cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-ink hover:underline underline-offset-4 decoration-cobalt"
            >
              Déconnexion
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:text-ink hover:underline underline-offset-4 decoration-cobalt"
            >
              Connexion
            </button>
          )}
        </nav>

        {/* Zone 3: Single primary action (+ compact mobile menu toggle) */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCart}
            className="inline-flex cursor-pointer items-center gap-2 rounded-sm bg-cobalt px-4 py-2 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors duration-150 hover:bg-cobalt-hover focus-visible:outline-2 focus-visible:outline-offset-2 tabular-nums min-h-[40px]"
          >
            <ShoppingBag className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{cartCount > 0 ? `Mon panier (${cartCount})` : 'Mon panier'}</span>
          </button>

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="inline-flex md:hidden cursor-pointer h-10 w-10 items-center justify-center rounded-sm border border-line bg-surface text-ink transition-colors hover:border-line-strong"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" strokeWidth={1.75} />
            ) : (
              <Menu className="h-5 w-5" strokeWidth={1.75} />
            )}
          </button>
        </div>
      </div>

      {/* Mobile navigation dropdown */}
      {mobileMenuOpen && (
        <nav
          aria-label="Navigation mobile"
          className="md:hidden border-t border-line bg-surface px-5 py-3"
        >
          <div className="flex flex-col divide-y divide-line">
            <button
              type="button"
              onClick={() => handleNav('store')}
              className="py-3 text-left text-sm font-medium text-ink min-h-[44px]"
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
              className="py-3 text-left text-sm font-medium text-ink min-h-[44px]"
            >
              Mes commandes
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => handleNav('admin')}
                className="py-3 text-left text-sm font-medium text-ink min-h-[44px]"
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
              className="py-3 text-left text-sm font-medium text-ink min-h-[44px]"
            >
              {isAuthenticated ? 'Déconnexion' : 'Connexion'}
            </button>
          </div>
        </nav>
      )}
    </header>
  );
}
