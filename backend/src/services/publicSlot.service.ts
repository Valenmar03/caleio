import type { Prisma } from "@prisma/client";
import { DateTime } from "luxon";
import { getActiveHolds } from "./pendingBooking.service";
import { ProfessionalService } from "./professionals.service";
import { SLOT_TAKEN } from "./appointments.service";

const professionalService = new ProfessionalService();

/** El único error de "ese horario no va" que ve quien reserva online. */
export function slotTakenError() {
  const err = new Error("Ese horario ya no está disponible. Elegí otro, por favor.") as Error & {
    status: number;
    code: string;
  };
  err.status = 409;
  err.code = SLOT_TAKEN;
  return err;
}

/**
 * De los profesionales dados, los que tienen ese horario entre los que se le ofrecen al cliente.
 * Usar la misma función que arma la lista garantiza que no se reserve nada que no se haya ofrecido.
 */
export async function findFreeProfessionals(p: {
  businessId: string;
  serviceId: string;
  startAt: Date;
  timezone: string;
  professionalIds: string[];
}): Promise<string[]> {
  const date = DateTime.fromJSDate(p.startAt, { zone: p.timezone }).toFormat("yyyy-MM-dd");

  const free = await Promise.all(
    p.professionalIds.map(async (professionalId) => {
      try {
        const { slots } = await professionalService.getAvailability({
          businessId: p.businessId,
          professionalId,
          date,
          serviceId: p.serviceId,
        });
        const offered = slots.some((slot) => new Date(slot.startAt).getTime() === p.startAt.getTime());
        return offered ? professionalId : null;
      } catch (err) {
        // Dado de baja, o ya no hace el servicio.
        if ((err as { status?: number }).status === 400) return null;
        throw err;
      }
    })
  );

  return free.filter((id): id is string => id !== null);
}

/**
 * Última mirada antes de ocupar el horario, ya con el lock del profesional: entre
 * findFreeProfessionals y este momento puede haber entrado otra reserva.
 */
export async function isStillFree(
  db: Prisma.TransactionClient,
  p: { businessId: string; professionalId: string; startAt: Date; endAt: Date }
) {
  const { businessId, professionalId, startAt, endAt } = p;
  const overlaps = { businessId, professionalId, startAt: { lt: endAt }, endAt: { gt: startAt } };

  const appointment = await db.appointment.findFirst({
    where: { ...overlaps, status: { in: ["PENDING_PAYMENT", "RESERVED", "DEPOSIT_PAID"] } },
    select: { id: true },
  });
  if (appointment) return false;

  if (await db.professionalUnavailability.findFirst({ where: overlaps, select: { id: true } })) return false;

  const holds = await getActiveHolds({ businessId, professionalIds: [professionalId], from: startAt, to: endAt, db });
  return holds.length === 0;
}
