import { vi } from "vitest";

export type FakePayment = { status: string; transaction_amount: number; external_reference: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Reemplaza fetch: ningún test sale a la red. */
export function installFakeMP() {
  const mp = {
    payments: new Map<string, FakePayment>(),
    preferences: [] as any[],
    failing: false,
  };

  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname !== "api.mercadopago.com") throw new Error(`fetch inesperado en un test: ${url}`);
    // Un negocio con el token vencido o mal cargado.
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth === "Bearer BROKEN-token") return json({ message: "invalid token" }, 401);
    if (mp.failing) return json({ message: "internal error" }, 500);

    if (url.pathname === "/checkout/preferences") {
      mp.preferences.push(JSON.parse(String(init?.body)));
      return json({ id: "pref-1", init_point: "https://mp.test/checkout" }, 201);
    }
    if (url.pathname === "/v1/payments/search") {
      // No filtra por referencia a propósito: el código tiene que comprobarla.
      const results = [...mp.payments].map(([id, p]) => ({ id: Number(id), ...p })).reverse();
      return json({ results });
    }
    const payment = mp.payments.get(url.pathname.replace("/v1/payments/", ""));
    return payment ? json(payment) : json({ message: "Payment not found" }, 404);
  });

  return mp;
}
