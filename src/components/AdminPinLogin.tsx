import { AlertTriangle, Delete, Lock, ShieldCheck } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { BrandMark } from './BrandMark';

interface AdminPinLoginProps {
  configured: boolean;
  initialMessage?: string | null;
  onAuthenticated: (expiresAtMs?: number) => void;
}

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];

export function AdminPinLogin({
  configured,
  initialMessage = null,
  onAuthenticated,
}: AdminPinLoginProps) {
  const [digits, setDigits] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialMessage);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    setErrorMessage(initialMessage);
  }, [initialMessage]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const t = window.setTimeout(() => setCooldownSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldownSeconds]);

  const submitPin = useCallback(
    async (candidate: string) => {
      if (!configured || submitting || cooldownSeconds > 0) return;
      if (!/^\d{4}$/.test(candidate)) {
        setErrorMessage('Saisissez un code à 4 chiffres.');
        return;
      }

      setSubmitting(true);
      setErrorMessage(null);
      try {
        const res = await fetch('/api/admin/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'LibrairieKoeur',
          },
          body: JSON.stringify({ pin: candidate }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
          expiresAtMs?: number;
          error?: string;
          retryAfterSeconds?: number;
        };

        if (res.ok && data.authenticated) {
          setDigits('');
          onAuthenticated(data.expiresAtMs);
          return;
        }

        // Always clear PIN immediately after a rejected attempt; never reveal partial matches.
        setDigits('');
        if (res.status === 429) {
          const retrySec = Number(data.retryAfterSeconds || 60);
          setCooldownSeconds(Math.max(1, retrySec));
          setErrorMessage(data.error || 'Trop de tentatives. Réessayez plus tard.');
        } else if (res.status === 503) {
          setErrorMessage(
            data.error ||
              "La variable d'environnement ADMIN_PIN (4 chiffres) n'est pas configurée.",
          );
        } else {
          setErrorMessage('Code PIN incorrect.');
        }
      } catch {
        setDigits('');
        setErrorMessage('Connexion au serveur impossible. Réessayez.');
      } finally {
        setSubmitting(false);
      }
    },
    [configured, submitting, cooldownSeconds, onAuthenticated],
  );

  const handleDigit = useCallback(
    (d: string) => {
      if (!configured || submitting || cooldownSeconds > 0) return;
      setErrorMessage(null);
      setDigits((prev) => (prev.length >= 4 ? prev : prev + d));
    },
    [configured, submitting, cooldownSeconds],
  );

  const handleBackspace = useCallback(() => {
    if (submitting) return;
    setErrorMessage(null);
    setDigits((prev) => prev.slice(0, -1));
  }, [submitting]);

  const handleClear = useCallback(() => {
    if (submitting) return;
    setErrorMessage(null);
    setDigits('');
  }, [submitting]);

  useEffect(() => {
    if (!configured) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === 'INPUT') return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Enter' && digits.length === 4) {
        e.preventDefault();
        void submitPin(digits);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [configured, digits, handleDigit, handleBackspace, submitPin]);

  const handleSubmitForm = (e: FormEvent) => {
    e.preventDefault();
    void submitPin(digits);
  };

  return (
    <div className="min-h-dvh bg-paper text-ink flex flex-col items-center justify-center px-3 py-4">
      <div className="w-full max-w-[340px] rounded-2xl border border-line bg-surface p-4 sm:p-6 shadow-[0_10px_30px_rgba(11,30,120,0.08)]">
        <div className="flex flex-col items-center text-center">
          <div className="flex items-center gap-2 text-navy font-extrabold text-base tracking-[-0.02em]">
            <BrandMark className="h-6 w-6 shrink-0" />
            <span>Librairie Kœur</span>
          </div>
          <div className="mt-2.5 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-navy text-white shadow-xs">
            <Lock className="h-4.5 w-4.5" strokeWidth={2} aria-hidden="true" />
          </div>
          <h1 className="mt-2 font-editorial text-2xl font-bold text-navy leading-tight">
            Administration
          </h1>
          <p className="mt-0.5 text-xs text-ink-muted">
            Accès réservé · Code PIN à 4 chiffres
          </p>
        </div>

        {!configured ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-danger-border bg-danger-soft p-3.5 text-xs text-danger space-y-1.5"
          >
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Configuration manquante</span>
            </div>
            <p className="leading-relaxed">
              La variable d&apos;environnement serveur{' '}
              <code className="rounded bg-white/70 px-1 py-0.5 font-mono font-bold">
                ADMIN_PIN
              </code>{' '}
              (exactement 4 chiffres) n&apos;est pas encore configurée. L&apos;accès administratif
              reste bloqué.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmitForm} className="mt-4 space-y-3" autoComplete="off">
            {/* Hidden-value masked password input for accessibility & mobile keyboards */}
            <div className="space-y-1.5">
              <label htmlFor="admin-pin-input" className="sr-only">
                Code PIN administrateur à 4 chiffres
              </label>
              <div className="relative">
                <input
                  id="admin-pin-input"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={4}
                  autoComplete="off"
                  spellCheck={false}
                  value={digits}
                  disabled={submitting || cooldownSeconds > 0}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/\D/g, '').slice(0, 4);
                    setErrorMessage(null);
                    setDigits(cleaned);
                  }}
                  placeholder="••••"
                  aria-invalid={Boolean(errorMessage)}
                  className="w-full rounded-xl border border-line bg-paper px-3 py-2 text-center text-xl font-bold tracking-[0.65em] text-navy placeholder:text-ink-subtle/60 focus:border-cobalt focus:outline-none min-h-[44px] tabular-nums"
                />
              </div>

              {/* Visual masked 4-dot progress indicator */}
              <div
                aria-hidden="true"
                className="flex items-center justify-center gap-3 py-0.5"
              >
                {[0, 1, 2, 3].map((idx) => (
                  <span
                    key={idx}
                    className={`h-2.5 w-2.5 rounded-full transition-all duration-150 ${
                      idx < digits.length ? 'bg-cobalt scale-110' : 'bg-line-strong'
                    }`}
                  />
                ))}
              </div>
            </div>

            {errorMessage && (
              <p
                role="alert"
                className="rounded-lg border border-danger-border bg-danger-soft px-3 py-1.5 text-center text-xs font-medium text-danger"
              >
                {errorMessage}
                {cooldownSeconds > 0 ? ` (${cooldownSeconds}s)` : ''}
              </p>
            )}

            {/* Touch-friendly numeric keypad for smartphones */}
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Clavier numérique">
              {KEYPAD_ROWS.flat().map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={submitting || cooldownSeconds > 0}
                  onClick={() => handleDigit(key)}
                  className="cursor-pointer rounded-xl border border-line bg-paper py-2.5 text-lg font-bold text-navy transition-colors hover:border-cobalt hover:bg-cobalt-soft active:scale-[0.96] disabled:opacity-50 min-h-[44px] tabular-nums"
                >
                  {key}
                </button>
              ))}
              <button
                type="button"
                disabled={submitting || digits.length === 0}
                onClick={handleClear}
                className="cursor-pointer rounded-xl border border-line bg-surface py-2.5 text-xs font-semibold text-ink-muted transition-colors hover:text-navy hover:border-line-strong active:scale-[0.96] disabled:opacity-40 min-h-[44px]"
              >
                Effacer
              </button>
              <button
                type="button"
                disabled={submitting || cooldownSeconds > 0}
                onClick={() => handleDigit('0')}
                className="cursor-pointer rounded-xl border border-line bg-paper py-2.5 text-lg font-bold text-navy transition-colors hover:border-cobalt hover:bg-cobalt-soft active:scale-[0.96] disabled:opacity-50 min-h-[44px] tabular-nums"
              >
                0
              </button>
              <button
                type="button"
                aria-label="Supprimer le dernier chiffre"
                disabled={submitting || digits.length === 0}
                onClick={handleBackspace}
                className="cursor-pointer inline-flex items-center justify-center rounded-xl border border-line bg-surface py-2.5 text-navy transition-colors hover:border-line-strong active:scale-[0.96] disabled:opacity-40 min-h-[44px]"
              >
                <Delete className="h-5 w-5" strokeWidth={1.85} aria-hidden="true" />
              </button>
            </div>

            <button
              type="submit"
              disabled={digits.length !== 4 || submitting || cooldownSeconds > 0}
              className="w-full inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-cobalt px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-cobalt-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 min-h-[44px]"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{submitting ? 'Vérification...' : 'Valider'}</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
