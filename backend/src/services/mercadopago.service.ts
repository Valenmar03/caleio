import { DateTime } from "luxon";

const MP_API = "https://api.mercadopago.com";

/** Minutos que dura el checkout: menos que lo que se retiene el horario. */
export const CHECKOUT_MINUTES = 25;

/** Medios en efectivo: tardan días en acreditarse y el turno quedaría en el aire. */
const EXCLUDED_PAYMENT_TYPES = ["ticket", "atm"];

export type MPPayment = {
  status: string;
  transaction_amount: number;
  external_reference: string;
};

/** Estados de un pago que MercadoPago todavía no resolvió. */
export const MP_IN_PROCESS_STATUSES = ["pending", "in_process", "authorized"];

async function mpFetch<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${MP_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(`MercadoPago error: ${JSON.stringify(body)}`), { status: 502 });
  }
  return res.json() as Promise<T>;
}

export async function createMPPreference(params: {
  accessToken: string;
  pendingBookingId: string;
  serviceName: string;
  depositAmount: number;
  slug: string;
  expiresAt: Date;
  timezone: string;
}): Promise<{ checkoutUrl: string; preferenceId: string }> {
  const { accessToken, pendingBookingId, serviceName, depositAmount, slug, expiresAt, timezone } = params;
  const appUrl = process.env.APP_URL ?? "http://localhost:5173";
  // MercadoPago solo acepta avisos y redirección automática con HTTPS.
  const isHttps = appUrl.startsWith("https://");

  const data = await mpFetch<{ init_point: string; id: string }>(accessToken, "/checkout/preferences", {
    method: "POST",
    body: JSON.stringify({
      items: [{ title: `Seña - ${serviceName}`, quantity: 1, unit_price: depositAmount, currency_id: "ARS" }],
      back_urls: {
        success: `${appUrl}/reservar/${slug}/pago-exitoso`,
        failure: `${appUrl}/reservar/${slug}/pago-fallido`,
        pending: `${appUrl}/reservar/${slug}/pago-pendiente`,
      },
      external_reference: pendingBookingId,
      payment_methods: { excluded_payment_types: EXCLUDED_PAYMENT_TYPES.map((id) => ({ id })) },
      expires: true,
      expiration_date_to: DateTime.fromJSDate(expiresAt, { zone: timezone }).toISO(),
      expiration_date_from: DateTime.now().setZone(timezone).toISO(),
      ...(isHttps && {
        notification_url: `${appUrl}/api/mercadopago/webhook/${pendingBookingId}`,
        auto_return: "approved",
      }),
    }),
  });
  return { checkoutUrl: data.init_point, preferenceId: data.id };
}

export function getMPPayment(accessToken: string, paymentId: string): Promise<MPPayment> {
  return mpFetch<MPPayment>(accessToken, `/v1/payments/${encodeURIComponent(paymentId)}`);
}

/**
 * Busca el pago de una seña: el aprobado si lo hay, si no el que está en
 * proceso, y si no el más reciente. Devuelve null si nunca se intentó pagar.
 */
export async function findMPPaymentId(accessToken: string, externalReference: string): Promise<string | null> {
  const query = new URLSearchParams({
    external_reference: externalReference,
    sort: "date_created",
    criteria: "desc",
    limit: "50",
  });
  const { results } = await mpFetch<{ results: (MPPayment & { id: number })[] }>(
    accessToken,
    `/v1/payments/search?${query}`
  );
  const own = results.filter((p) => p.external_reference === externalReference);
  const best =
    own.find((p) => p.status === "approved") ??
    own.find((p) => MP_IN_PROCESS_STATUSES.includes(p.status)) ??
    own[0];
  return best ? String(best.id) : null;
}
