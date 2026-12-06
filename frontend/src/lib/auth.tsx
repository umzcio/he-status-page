'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { adminApi } from './adminApi';
import { ssoErrorMessage } from './ssoErrors';

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

type AuthProvider = 'cas' | 'oidc' | 'saml';

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (provider?: AuthProvider) => void;
  logout: () => void;
  error: string | null;
}

const AuthContext = createContext<AuthContextType | null>(null);

const API_URL = process.env.NEXT_PUBLIC_API_URL || '';

// Set when this tab starts an SSO sign-in. A ?code= arriving without it wasn't
// asked for here (e.g. a link from someone else), so it is not redeemed. The
// backend independently refuses codes from another browser's sign-in.
const SSO_PENDING_KEY = 'hsp_sso_pending';

function takeSsoPending(): boolean {
  try {
    const pending = window.sessionStorage.getItem(SSO_PENDING_KEY) === '1';
    window.sessionStorage.removeItem(SSO_PENDING_KEY);
    return pending;
  } catch {
    return false;
  }
}

// Ask the backend who we are. The HttpOnly session cookie is sent automatically
// (credentials: 'include'); a 200 means an active session, 401 means none.
// The cookie — not any client-held token — is the source of truth.
async function fetchStatus(): Promise<User | null> {
  const res = await fetch(`${API_URL}/api/admin/auth/status`, { credentials: 'include' });
  if (!res.ok) return null;
  const data = await res.json();
  return (data.user as User) ?? null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // One-time, mount-only bootstrap of auth state. There is no token in JS or
  // localStorage anymore — the session lives entirely in an HttpOnly cookie, so
  // we always (re)validate against the backend:
  //   - ?error  -> a short code from an SSO callback: show the fixed message
  //                for it (never text from the URL), scrub the URL, and still
  //                check the session — a signed-in admin stays signed in.
  //   - ?code   -> scrub the URL; if this tab started the sign-in, POST the
  //                one-time code to /auth/exchange (which sets the cookie);
  //                then hydrate via /auth/status either way.
  //   - else    -> hydrate directly from /auth/status (existing cookie).
  // The single async flow is guarded by `active` so a late response can't set
  // state after unmount.
  useEffect(() => {
    let active = true;

    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get('code');
    let notice = ssoErrorMessage(params.get('error'));
    const signInPending = takeSsoPending();

    if (notice || urlCode) {
      // Scrub ?code / ?error immediately so they never linger in history.
      window.history.replaceState({}, '', window.location.pathname);
    }

    (async () => {
      try {
        // Redeem the code only if this tab started a sign-in. Whatever happens,
        // the real session state below decides what the page shows.
        if (urlCode && signInPending) {
          const res = await fetch(`${API_URL}/api/admin/auth/exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ code: urlCode }),
          });
          if (!active) return;
          if (!res.ok) notice = 'Sign-in failed. Please try again.';
        }

        const currentUser = await fetchStatus();
        if (!active) return;
        setUser(currentUser);
        if (!currentUser && notice) setError(notice);
      } catch {
        if (active) setError('Failed to process authentication response');
      } finally {
        if (active) setIsLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const login = useCallback((provider: AuthProvider = 'cas') => {
    // Redirect to the chosen SSO provider's login via the backend.
    try {
      window.sessionStorage.setItem(SSO_PENDING_KEY, '1');
    } catch {
      // Storage unavailable: the returning code won't be redeemed; sign-in fails safely.
    }
    window.location.href = `${API_URL}/api/admin/${provider}/login`;
  }, []);

  const logout = useCallback(async () => {
    try {
      // Clears the HttpOnly cookies server-side. The CSRF header is attached
      // automatically by the shared axios instance.
      await adminApi.post(`${API_URL}/api/admin/auth/logout`, {});
    } catch {
      // Even if the request fails, drop local state so the UI returns to login.
    }
    setUser(null);
    setError(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, isAuthenticated: !!user, isLoading, login, logout, error }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
