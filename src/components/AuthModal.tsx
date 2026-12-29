import { signInWithPopup } from 'firebase/auth';
import { Loader2, Users, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { auth, googleProvider } from '../firebase';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: () => void;
  reasonMessage?: string;
}

function GoogleGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5 shrink-0"
      aria-hidden="true"
    >
      <path
        fill="#FFFFFF"
        d="M21.35 11.1H12v3.2h5.35c-.25 1.4-1.65 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.95s2.63-5.95 5.85-5.95c1.83 0 3.06.78 3.76 1.45l2.57-2.48C16.68 3.93 14.55 3 12 3 7.03 3 3 7.03 3 12s4.03 9 9 9c5.19 0 8.63-3.65 8.63-8.79 0-.59-.07-1.04-.15-1.11h-.13Z"
      />
    </svg>
  );
}

export function AuthModal({
  open,
  onClose,
  onAuthenticated,
  reasonMessage,
}: AuthModalProps) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    setLoading(false);
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose, loading]);

  if (!open) return null;

  const mapAuthError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-closed-by-user') {
      return 'Connexion Google annulée. Vous pouvez réessayer à tout moment.';
    }
    if (code === 'auth/cancelled-popup-request') {
      return 'Connexion Google annulée.';
    }
    if (code === 'auth/popup-blocked') {
      return 'La fenêtre Google a été bloquée par votre navigateur. Autorisez les fenêtres pop-up puis réessayez.';
    }
    if (code === 'auth/network-request-failed') {
      return 'Connexion réseau interrompue. Vérifiez votre connexion Internet puis réessayez.';
    }
    if (code === 'auth/unauthorized-domain') {
      return 'Ce domaine n’est pas encore autorisé dans Firebase Authentication.';
    }
    return 'Impossible de finaliser la connexion Google pour le moment.';
  };

  const handleGoogleSignIn = async () => {
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
      onAuthenticated();
      onClose();
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-navy/45 p-3.5 sm:p-6 backdrop-blur-[2px] overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={() => {
        if (!loading) onClose();
      }}
    >
      <div
        className="animate-modal-enter relative w-full max-w-[380px] max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-line bg-surface p-5 sm:p-8 shadow-xl my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          aria-label="Fermer"
          className="absolute right-3.5 top-3.5 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-paper hover:text-navy disabled:opacity-40"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex flex-col items-center text-center pt-1">
          <div className="mb-3.5 inline-flex h-13 w-13 items-center justify-center rounded-full bg-cobalt-soft text-cobalt">
            <Users className="h-6 w-6" strokeWidth={2} aria-hidden="true" />
          </div>
          <h2
            id="auth-modal-title"
            className="font-editorial text-2xl sm:text-[26px] font-extrabold text-navy leading-tight"
          >
            Connectez-vous
          </h2>
          <p className="mt-2 max-w-[30ch] text-xs sm:text-[13px] leading-relaxed text-ink-muted">
            {reasonMessage ||
              'Utilisez votre compte Google pour accéder à vos commandes et à vos livres PDF.'}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGoogleSignIn()}
          className="mt-6 w-full inline-flex cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-cobalt px-4 py-3.5 text-sm font-semibold text-white transition-all duration-150 hover:bg-cobalt-hover active:scale-[0.98] disabled:opacity-65 disabled:cursor-wait min-h-[48px] shadow-xs"
        >
          {loading ? (
            <>
              <Loader2 className="h-4.5 w-4.5 animate-spin shrink-0" aria-hidden="true" />
              <span>Connexion en cours…</span>
            </>
          ) : (
            <>
              <GoogleGlyph />
              <span>Continuer avec Google</span>
            </>
          )}
        </button>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-center text-xs font-medium text-[#991b1b] leading-relaxed"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
