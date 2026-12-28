import { Download, WifiOff, X } from 'lucide-react';
import { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/30 bg-white/15 backdrop-blur-xs px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/25 whitespace-nowrap shrink-0 min-h-[44px]"
      >
        <Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
        <span>Installer l’application</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/30 bg-white/15 backdrop-blur-xs px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/25 whitespace-nowrap shrink-0 min-h-[44px]"
        >
          <Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          <span>Installer sur iOS</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <h3 className="font-editorial text-2xl font-bold text-navy">
                  Installer sur iPhone ou iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Fermer"
                  className="cursor-pointer rounded-lg p-1 text-ink-muted hover:bg-paper hover:text-navy"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-4 space-y-2 text-sm text-ink-muted leading-relaxed list-decimal list-inside">
                <li>Appuyez sur le bouton <strong className="text-navy">Partager</strong> dans Safari.</li>
                <li>Sélectionnez <strong className="text-navy">Sur l’écran d’accueil</strong>.</li>
                <li>Confirmez en appuyant sur <strong className="text-navy">Ajouter</strong>.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full cursor-pointer rounded-xl bg-indigo-cta py-2.5 text-sm font-semibold text-white hover:bg-indigo-cta-hover transition-colors"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-4 left-3 right-3 sm:right-auto sm:left-4 z-50 inline-flex max-w-md items-center gap-2 rounded-xl border border-line-strong bg-navy px-3.5 py-2.5 text-xs font-semibold text-white shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="leading-snug">Mode hors connexion — Catalogue mis en cache affiché.</span>
    </div>
  );
}
