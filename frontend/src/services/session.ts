import type { AuthUser } from "../context/AuthContext";

export type SessionResult =
  | { status: "ok"; accessToken: string; user?: AuthUser }
  | { status: "expired" } // el servidor respondió 401
  | { status: "unavailable" }; // sin conexión, 429 o 5xx

async function requestRefresh(): Promise<SessionResult> {
  try {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
      // Un pedido colgado trabaría la renovación en todas las pestañas.
      signal: AbortSignal.timeout?.(20_000),
    });
    if (res.status === 401) return { status: "expired" };
    if (!res.ok) return { status: "unavailable" };
    const data = await res.json();
    return { status: "ok", accessToken: data.accessToken, user: data.user };
  } catch {
    return { status: "unavailable" };
  }
}

// La cookie se reemplaza en cada renovación: si dos pestañas mandan la misma, una pierde la sesión.
async function withTabLock<T>(fn: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request("caleio-session", fn) : await fn();
}

let inFlight: Promise<SessionResult> | null = null;

/** Todas las renovaciones pasan por acá: de a una, aunque la pidan varios a la vez. */
export function renewSession(): Promise<SessionResult> {
  inFlight ??= withTabLock(requestRefresh).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
