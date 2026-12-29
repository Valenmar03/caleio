import type { Request, Response } from "express";
import { confirmDepositPayment } from "../services/deposit.service";

/**
 * Aviso de MercadoPago sobre el pago de una seña. No se confía en su contenido:
 * solo dice qué pago mirar, y el estado sale de la API con el token del negocio.
 * Con 500, MercadoPago reintenta más tarde.
 */
export async function mercadoPagoWebhookHandler(req: Request, res: Response) {
  const pendingBookingId = req.params["pendingBookingId"] as string;
  // Llegan dos formatos: ?type=payment&data.id=N y ?topic=payment&id=N.
  const type = req.query["type"] ?? req.query["topic"] ?? req.body?.type;
  const paymentId = String(req.query["data.id"] ?? req.query["id"] ?? req.body?.data?.id ?? "");

  if (type !== "payment" || !/^\d{1,30}$/.test(paymentId)) return res.sendStatus(200);

  try {
    await confirmDepositPayment(pendingBookingId, paymentId);
    return res.sendStatus(200);
  } catch (err) {
    const { status, message } = err as Error & { status?: number };
    console.error(`[mercadopago] aviso de la reserva ${pendingBookingId}: ${message}`);
    return res.sendStatus(status === 400 || status === 404 ? 200 : 500);
  }
}
