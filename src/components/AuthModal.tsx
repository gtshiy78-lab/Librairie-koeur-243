import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { Users, X } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { auth, googleProvider } from '../firebase';
import { normalizeName } from '../utils/crypto';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: () => void;
  reasonMessage?: string;
}

export function AuthModal({
  open,
  onClose,
  onAuthenticated,
  reasonMessage,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const mapAuthError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-closed-by-user') return 'Fenêtre de connexion fermée.';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
      return 'Adresse e-mail ou mot de passe incorrect.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Un compte existe déjà avec cette adresse e-mail.';
    }
    if (code === 'auth/weak-password') {
      return 'Le mot de passe doit contenir au moins 6 caractères.';
    }
    if (code === 'auth/operation-not-allowed') {
      return 'La connexion par e-mail doit encore être activée dans la console Firebase. Utilisez Google en attendant.';
    }
    return 'Impossible de finaliser la connexion pour le moment.';
  };

  const handleGoogleSignIn = async () => {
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

  const handleEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Veuillez saisir votre adresse e-mail et votre mot de passe.');
      return;
    }
    if (mode === 'register' && fullName.trim().length < 2) {
      setError('Veuillez indiquer votre nom complet.');
      return;
    }
    setLoading(true);
    try {
      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        const normalizedFullName = normalizeName(fullName);
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: normalizedFullName });
      }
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter relative w-full max-w-md rounded-2xl border border-line bg-surface p-6 sm:p-8 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer"
          className="absolute right-4 top-4 cursor-pointer rounded-lg p-1.5 text-ink-muted hover:bg-paper hover:text-navy"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex flex-col items-center text-center">
          <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full bg-cobalt-soft text-cobalt">
            <Users className="h-6 w-6" strokeWidth={2} aria-hidden="true" />
          </div>
          <h2
            id="auth-modal-title"
            className="font-editorial text-2xl sm:text-[26px] font-extrabold text-navy"
          >
            {mode === 'login' ? 'Connectez-vous' : 'Créer un compte'}
          </h2>
          <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-ink-muted">
            {reasonMessage ||
              'Pour acheter des livres PDF et conserver votre bibliothèque, connectez-vous ou créez un compte.'}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={handleGoogleSignIn}
          className="mt-6 w-full cursor-pointer rounded-xl bg-cobalt px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-cobalt-hover disabled:opacity-60 min-h-[46px]"
        >
          Continuer avec Google
        </button>

        <div className="my-5 flex items-center gap-3 text-xs text-ink-subtle">
          <div className="h-px flex-1 bg-line" />
          <span>ou par e-mail</span>
          <div className="h-px flex-1 bg-line" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-semibold text-navy mb-1">
                Nom complet
              </label>
              <input
                id="auth-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value.toUpperCase())}
                placeholder="EX. JEAN MBUYI"
                className="w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-sm uppercase text-ink focus:border-cobalt focus:bg-surface focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-semibold text-navy mb-1">
              Adresse e-mail
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="vous@exemple.com"
              className="w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-cobalt focus:bg-surface focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-semibold text-navy mb-1">
              Mot de passe
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Au moins 6 caractères"
              className="w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-cobalt focus:bg-surface focus:outline-none"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-[#991B1B] leading-relaxed">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full cursor-pointer rounded-xl bg-indigo-cta px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-indigo-cta-hover disabled:opacity-60 min-h-[46px]"
          >
            {loading
              ? 'Patientez…'
              : mode === 'login'
                ? 'Se connecter'
                : 'Créer mon compte'}
          </button>
        </form>

        <div className="mt-5 flex flex-col items-center gap-2 text-xs text-ink-muted">
          <p>
            {mode === 'login' ? (
              <>
                Pas encore de compte ?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError('');
                  }}
                  className="cursor-pointer font-semibold text-cobalt hover:underline"
                >
                  S’inscrire
                </button>
              </>
            ) : (
              <>
                Déjà inscrit ?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                  }}
                  className="cursor-pointer font-semibold text-cobalt hover:underline"
                >
                  Se connecter
                </button>
              </>
            )}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer text-xs font-semibold text-ink-subtle hover:text-navy"
          >
            Plus tard
          </button>
        </div>
      </div>
    </div>
  );
}

