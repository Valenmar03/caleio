import { createContext, useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { setAccessToken } from "../services/api";
import { renewSession } from "../services/session";

export type AuthUser = {
  id: string;
  email: string | null;
  username: string | null;
  role: "OWNER" | "PRO";
  businessId: string;
  professionalId?: string;
  phone?: string | null;
};

export type AuthContextValue = {
  user: AuthUser | null;
  isLoading: boolean;
  /** No se pudo preguntar si hay sesión: no es lo mismo que no tenerla. */
  connectionError: boolean;
  retry: () => void;
  login: (slug: string, identifier: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

const RETRY_DELAYS_MS = [1000, 3000];

async function restoreSession() {
  let result = await renewSession();
  for (const delay of RETRY_DELAYS_MS) {
    if (result.status !== "unavailable") break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await renewSession();
  }
  return result;
}

function getRedirectUrl(): string {
  const slug = localStorage.getItem("lastSlug");
  return slug ? `/login/${slug}` : "/login";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const [connectionError, setConnectionError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Silent refresh on boot
  useEffect(() => {
    let active = true;
    restoreSession().then((result) => {
      if (!active) return;
      if (result.status === "ok") {
        setAccessToken(result.accessToken);
        if (result.user) setUser(result.user);
      }
      setConnectionError(result.status === "unavailable");
      setIsLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  const retry = useCallback(() => {
    setIsLoading(true);
    setConnectionError(false);
    setAttempt((n) => n + 1);
  }, []);

  const login = useCallback(async (slug: string, identifier: string, password: string) => {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ slug, identifier, password }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: "Login failed" }));
      throw new Error(data.error ?? "Login failed");
    }

    const data = await res.json();
    setAccessToken(data.accessToken);
    setUser(data.user);
    localStorage.setItem("lastSlug", slug);
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // ignore network errors on logout
    }
    setAccessToken(null);
    setUser(null);
    window.location.href = getRedirectUrl();
  }, []);

  return (
    <AuthContext.Provider value={{ user, isLoading, connectionError, retry, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
