/**
 * Lista las señas pagadas que quedaron sin turno y que el proceso periódico ya
 * no revisa (más de 24 horas). Solo lee: no crea turnos, no manda emails y no
 * escribe en la base.
 *
 * Uso: node dist/scripts/listar-senas-sin-turno.js
 */
import { prisma } from "../db/prisma";
import { PENDING_LOOKBACK_HOURS } from "../jobs/deposit.job";
import { findMPPaymentId, getMPPayment } from "../services/mercadopago.service";

export async function listUnbookedDeposits(now: Date = new Date()) {
  const old = await prisma.pendingBooking.findMany({
    where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - PENDING_LOOKBACK_HOURS * 3_600_000) } },
    orderBy: { createdAt: "asc" },
  });

  const rows = [];
  for (const pending of old) {
    try {
      const business = await prisma.business.findUnique({
        where: { id: pending.businessId },
        select: { name: true, timezone: true, mpAccessToken: true },
      });
      if (!business?.mpAccessToken) continue;

      const paymentId = await findMPPaymentId(business.mpAccessToken, pending.id);
      if (!paymentId) continue;
      const payment = await getMPPayment(business.mpAccessToken, paymentId);
      if (payment.status !== "approved") continue;

      const client = await prisma.client.findUnique({ where: { id: pending.clientId } });
      rows.push({
        business: business.name,
        client: client?.fullName ?? "",
        phone: client?.phone ?? "",
        startAt: pending.startAt.toLocaleString("es-AR", { timeZone: business.timezone }),
        amount: payment.transaction_amount,
        paymentId,
      });
    } catch (err) {
      console.error(`No se pudo revisar la reserva ${pending.id}: ${(err as Error).message}`);
    }
  }
  return rows;
}

if (require.main === module) {
  listUnbookedDeposits()
    .then((rows) => {
      if (rows.length === 0) console.log("No hay señas pagadas sin turno.");
      else console.table(rows);
    })
    .finally(() => prisma.$disconnect());
}
