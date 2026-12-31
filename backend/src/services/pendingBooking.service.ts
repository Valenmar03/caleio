import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";

/** Minutos que una reserva sin pagar retiene su horario. */
export const HOLD_MINUTES = 30;

/**
 * Horarios retenidos por reservas pendientes de seña que se superponen con [from, to).
 * Retienen las que todavía están dentro del plazo para pagar y las que tienen
 * un pago en proceso en MercadoPago.
 */
export async function getActiveHolds(params: {
  businessId: string;
  professionalIds: string[];
  from: Date;
  to: Date;
  now?: Date;
  /** La transacción de quien llama, cuando ya tiene el lock del profesional. */
  db?: Prisma.TransactionClient;
}): Promise<{ professionalId: string; startAt: Date; endAt: Date }[]> {
  const { businessId, professionalIds, from, to, now = new Date(), db = prisma } = params;

  const pending = await db.pendingBooking.findMany({
    where: {
      businessId,
      professionalId: { in: professionalIds },
      startAt: { lt: to },
      OR: [
        { status: "PROCESSING" },
        { status: "PENDING", createdAt: { gte: new Date(now.getTime() - HOLD_MINUTES * 60_000) } },
      ],
    },
  });
  if (pending.length === 0) return [];

  // PendingBooking no tiene relación con Service: la duración se busca aparte.
  const services = await db.service.findMany({
    where: { id: { in: pending.map((p) => p.serviceId) } },
    select: { id: true, durationMin: true },
  });
  const durations = new Map(services.map((s) => [s.id, s.durationMin]));

  return pending
    .map((p) => ({
      professionalId: p.professionalId,
      startAt: p.startAt,
      endAt: new Date(p.startAt.getTime() + (durations.get(p.serviceId) ?? 0) * 60_000),
    }))
    .filter((hold) => hold.endAt > from);
}
