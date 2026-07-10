import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { meApi } from "../api/me";
import { AUTH_EVENT, ApiError } from "../api/client";
import { clearToken, getToken, setToken } from "./tokenStorage";
import { clearProfilePromptDismissal } from "../utils/profileCompletion";
import type { MeResponse } from "../types/api";

interface AuthContextValue {
  me: MeResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  /** Store the ETIC session token and load /me. `rememberMe` keeps the session across
   * browser restarts (localStorage) rather than only across page refreshes. */
  loginWithToken: (token: string, rememberMe?: boolean) => Promise<void>;
  logout: () => void;
  /** True when `me.permissions` includes the given code (or the wildcard `*`). Server
   * remains authoritative. */
  hasPermission: (permission: string) => boolean;
  /** True when the connected member is a super administrateur (holds `*`). */
  isSuperadmin: boolean;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    setError(null);
    try {
      const response = await meApi.get();
      setMe(response);
    } catch (err) {
      setMe(null);
      clearToken();
      if (err instanceof ApiError) {
        if (err.status === 403) {
          setError("Votre compte est désactivé.");
        } else if (err.status === 404) {
          setError("Ce compte Google n'est associé à aucun membre connu.");
        } else if (err.status !== 401) {
          setError(err.message);
        }
      }
      // Re-throw so callers (e.g. the login callback) can react instead of
      // silently believing the login succeeded and redirecting to a guarded page.
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (getToken()) {
      // On mount we only probe an existing token; swallow the rejection here.
      loadMe().catch(() => {});
    } else {
      setIsLoading(false);
    }
  }, [loadMe]);

  useEffect(() => {
    const handleUnauthorized = () => {
      setMe(null);
      setError("Session expirée. Merci de vous reconnecter.");
    };
    window.addEventListener(AUTH_EVENT, handleUnauthorized);
    return () => window.removeEventListener(AUTH_EVENT, handleUnauthorized);
  }, []);

  const loginWithToken = useCallback(
    async (token: string, rememberMe = false) => {
      setToken(token, { persist: rememberMe });
      setIsLoading(true);
      await loadMe();
    },
    [loadMe],
  );

  const logout = useCallback(() => {
    clearToken();
    // "Ignorer" on the profile-completion dialog only holds for the login session.
    clearProfilePromptDismissal();
    setMe(null);
    setError(null);
  }, []);

  // A super administrateur holds the wildcard "*", which grants every permission.
  const hasPermission = useCallback(
    (permission: string) =>
      me?.permissions.includes(permission) || me?.permissions.includes("*") || false,
    [me],
  );

  const isSuperadmin = me?.is_superadmin ?? me?.permissions.includes("*") ?? false;

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      isAuthenticated: !!me,
      isLoading,
      error,
      loginWithToken,
      logout,
      hasPermission,
      isSuperadmin,
      refresh: loadMe,
    }),
    [me, isLoading, error, loginWithToken, logout, hasPermission, isSuperadmin, loadMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
