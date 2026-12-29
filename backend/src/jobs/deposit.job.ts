import { prisma } from "../db/prisma";
import { confirmDepositPayment, markDepositUnverified, notifyDepositReview } from "../services/deposit.service";
import { findMPPaymentId } from "../services/mercadopago.service";

/** Antigüedad máxima de una reserva sin pago en curso que se sigue revisando. */
export const PENDING_LOOKBACK_HOURS = 24;

/**
 * Recupera señas de las que no llegó el aviso de MercadoPago ni volvió el
 * navegador, y reintenta los avisos de revisión que no se pudieron enviar.
 */
export async function runDepositJob(now: Date = new Date()): Promise<void> {
  const open = await prisma.pendingBooking.findMany({
    where: {
      OR: [
        { status: "PROCESSING" },
        { status: "PENDING", createdAt: { gte: new Date(now.getTime() - PENDING_LOOKBACK_HOURS * 3_600_000) } },
      ],
    },
    select: { id: true, businessId: true, status: true, paymentId: true, startAt: true },
    orderBy: { createdAt: "asc" },
  });

  // De a una, para no saturar a MercadoPago ni el pool de la base.
  for (const pending of open) {
    // Un pago en proceso que no se puede consultar no retiene el horario para siempre.
    const giveUpIfDue = async () => {
      if (pending.status === "PROCESSING" && pending.startAt <= now) await markDepositUnverified(pending.id);
    };
    try {
      const business = await prisma.business.findUnique({
        where: { id: pending.businessId },
        select: { mpAccessToken: true },
      });
      if (!business?.mpAccessToken) {
        await giveUpIfDue();
        continue;
      }

      // Primero el pago que se está esperando: si se rechazó, la búsqueda puede
      // devolver otro intento y el horario quedaría retenido para siempre.
      if (pending.status === "PROCESSING" && pending.paymentId) {
        const { outcome } = await confirmDepositPayment(pending.id, pending.paymentId);
        if (outcome === "CONFIRMED" || outcome === "NEEDS_REVIEW") continue;
      }

      const paymentId = await findMPPaymentId(business.mpAccessToken, pending.id);
      if (paymentId) await confirmDepositPayment(pending.id, paymentId);
    } catch (err) {
      console.error(`[deposit.job] reserva ${pending.id}:`, (err as Error).message);
      await giveUpIfDue().catch((e) => console.error(`[deposit.job] reserva ${pending.id}:`, e));
    }
  }

  const unnotified = await prisma.pendingBooking.findMany({
    where: { status: "NEEDS_REVIEW", ownerNotifiedAt: null },
    select: { id: true },
  });
  for (const { id } of unnotified) {
    await notifyDepositReview(id).catch((err) => console.error(`[deposit.job] aviso, reserva ${id}:`, err));
  }
}
