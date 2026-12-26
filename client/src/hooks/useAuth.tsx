import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { PublicUser } from '@krikbuzz/shared';
import { api, ApiError, getStoredToken, setStoredToken } from '../lib/api.js';

interface AuthContextValue {
  user: PublicUser | null;
  token: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredToken()));

  useEffect(() => {
    let active = true;
    const verifySession = () => {
      const stored = getStoredToken();
      if (!stored) {
        if (active) setLoading(false);
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (active) setLoading(false);
        return;
      }

      api
        .me()
        .then((res) => {
          if (active) setUser(res.user);
        })
        .catch((err) => {
          // Clear token only on genuine auth rejection — never wipe session due to being offline
          if (active && err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            setStoredToken(null);
            setToken(null);
            setUser(null);
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };

    verifySession();
    window.addEventListener('online', verifySession);

    return () => {
      active = false;
      window.removeEventListener('online', verifySession);
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    setStoredToken(res.token);
    setToken(res.token);
    setUser(res.user);
  }, []);

  const signup = useCallback(async (name: string, email: string, password: string) => {
    const res = await api.signup({ name, email, password });
    setStoredToken(res.token);
    setToken(res.token);
    setUser(res.user);
  }, []);

  const logout = useCallback(() => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, token, loading, login, signup, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
