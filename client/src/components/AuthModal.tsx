import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth.js';

interface AuthModalProps {
  isOpen: boolean;
  initialMode: 'login' | 'signup';
  onClose: () => void;
  isOffline?: boolean;
}

const BACKDROP_DRAG_TOLERANCE_PX = 10;

export function AuthModal({ isOpen, initialMode, onClose, isOffline = false }: AuthModalProps) {
  const { login, signup } = useAuth();
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const submittingRef = useRef(false);
  const wasOpenRef = useRef(false);
  const backdropPointerRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false
  });

  // Always keep latest close callback in a ref so parent re-renders from live WebSocket
  // updates can never re-run the focus-trap or initial-focus effects.
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Reset form mode and stale error strictly on genuine modal open (false -> true).
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setMode(initialMode);
      setError(null);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, initialMode]);

  // Focus initialization, keyboard trap, Escape handling, and background scroll lock.
  // Depends ONLY on [isOpen] so live score/WS updates never steal focus from inputs.
  useEffect(() => {
    if (!isOpen) return;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      // Do not steal focus if the user already tapped an input before this tick fired.
      if (dialogRef.current && dialogRef.current.contains(document.activeElement)) {
        return;
      }
      const firstInput = dialogRef.current?.querySelector<HTMLElement>('input');
      firstInput?.focus();
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleBackdropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.isPrimary && e.button === 0 && e.target === e.currentTarget) {
      backdropPointerRef.current = { x: e.clientX, y: e.clientY, active: true };
    } else {
      backdropPointerRef.current.active = false;
    }
  };

  const handleBackdropCancel = () => {
    backdropPointerRef.current.active = false;
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const start = backdropPointerRef.current;
    backdropPointerRef.current.active = false;

    if (
      submittingRef.current ||
      !start.active ||
      e.target !== e.currentTarget
    ) {
      return;
    }

    const movedPx = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    if (movedPx > BACKDROP_DRAG_TOLERANCE_PX) {
      return;
    }

    onCloseRef.current();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (isOffline) {
      setError('Sign in and registration require an internet connection.');
      return;
    }

    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        await signup(name.trim(), email.trim(), password);
      }
      setName('');
      setEmail('');
      setPassword('');
      onCloseRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto overscroll-contain bg-black/70 p-3 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onPointerDown={handleBackdropPointerDown}
      onPointerCancel={handleBackdropCancel}
      onScroll={handleBackdropCancel}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        className="glass-card relative my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onCloseRef.current()}
          className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition hover:bg-navy-800 hover:text-white"
          aria-label="Close dialog"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <h2 id="auth-modal-title" className="pr-10 text-xl font-bold text-white">
          {mode === 'login' ? 'Sign in to Krikbuzz Live' : 'Create your fan account'}
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          {mode === 'login'
            ? 'Predict upcoming overs, climb the leaderboard, and join live fan chat.'
            : 'Public registration creates a fan account with instant access to predictions and chat.'}
        </p>

        <div className="mt-5 grid grid-cols-2 rounded-xl bg-navy-950 p-1" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`min-h-[40px] rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'login'
                ? 'bg-emerald-500 text-navy-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`min-h-[40px] rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'signup'
                ? 'bg-emerald-500 text-navy-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {mode === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="mb-1 block text-xs font-semibold text-slate-300">
                Display name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                maxLength={60}
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Viraj Patel"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-navy-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 transition focus:border-emerald-500 focus:outline-none sm:text-sm"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="mb-1 block text-xs font-semibold text-slate-300">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              autoComplete={mode === 'login' ? 'username' : 'email'}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-navy-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 transition focus:border-emerald-500 focus:outline-none sm:text-sm"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="mb-1 block text-xs font-semibold text-slate-300">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'signup' ? 8 : 1}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'Minimum 8 characters' : 'Enter your password'}
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-navy-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 transition focus:border-emerald-500 focus:outline-none sm:text-sm"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {isOffline && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>Sign in and registration require an internet connection.</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || isOffline}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-navy-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>{mode === 'login' ? 'Sign in' : 'Create fan account'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
