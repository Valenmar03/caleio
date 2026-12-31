import { renewSession } from "./session";

const API_URL = "/api";

let _accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  _accessToken = token;
}

const CONNECTION_ERROR = "No pudimos conectar. Probá de nuevo en un momento.";

/** fetch con el acceso actual; si venció, renueva la sesión y repite el pedido una vez. */
async function fetchWithSession(
  path: string,
  init: RequestInit,
  headers: Record<string, string>,
): Promise<Response> {
  const send = () => {
    if (_accessToken) headers["Authorization"] = `Bearer ${_accessToken}`;
    return fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  };

  const res = await send();
  if (res.status !== 401) return res;

  const session = await renewSession();
  // Sin poder preguntar no se sabe si la sesión venció: no se toca.
  if (session.status === "unavailable") throw new Error(CONNECTION_ERROR);
  if (session.status === "ok") {
    setAccessToken(session.accessToken);
    const retry = await send();
    if (retry.status !== 401) return retry;
  }

  setAccessToken(null);
  window.location.href = "/login";
  throw new Error("Session expired");
}

async function toError(res: Response) {
  const body = await res.json().catch(() => ({ error: "Request failed" }));
  const err = new Error(body.error ?? "Request failed") as Error & { status: number; body: unknown };
  err.status = res.status;
  err.body = body;
  return err;
}

export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options?.headers as Record<string, string>) ?? {}),
  };

  const res = await fetchWithSession(path, options ?? {}, headers);
  if (!res.ok) throw await toError(res);

  if (res.status === 204 || res.headers.get("content-length") === "0") {
    return undefined as T;
  }

  return res.json();
}

export async function apiFetchFormData<T>(path: string, formData: FormData): Promise<T> {
  const res = await fetchWithSession(path, { method: "POST", body: formData }, {});
  if (!res.ok) throw await toError(res);
  return res.json();
}
