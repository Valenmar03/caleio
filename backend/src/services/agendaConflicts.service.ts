import { prisma } from "../db/prisma";
import { sendAppointmentCanceled } from "./email.service";
import { formatWaDate, formatWaTime } from "./whatsapp.service";

/** Turnos que quedan adentro de un rango en el que el local o el profesional no van a atender. */
export function findConflicts(p: { businessId: string; professionalId?: string; from: Date; to: Date }) {
  return prisma.appointment.findMany({
    where: {
      businessId: p.businessId,
      professionalId: p.professionalId,
      status: { in: ["PENDING_PAYMENT", "RESERVED", "DEPOSIT_PAID"] },
      startAt: { lt: p.to },
      endAt: { gt: p.from },
    },
    select: {
      id: true,
      startAt: true,
      endAt: true,
      status: true,
      client: { select: { fullName: true, email: true } },
      service: { select: { name: true } },
      professional: { select: { name: true } },
    },
    orderBy: { startAt: "asc" },
  });
}

export type AgendaConflict = Awaited<ReturnType<typeof findConflicts>>[number];

/** Corta el alta hasta que el local decida qué hacer con los turnos. */
export function conflictsError(conflicts: AgendaConflict[]) {
  const err = new Error("CONFLICTING_APPOINTMENTS") as Error & { status: number; conflicts: AgendaConflict[] };
  err.status = 409;
  err.conflicts = conflicts;
  return err;
}

export async function cancelConflicts(p: { businessId: string; conflicts: AgendaConflict[]; reason?: string }) {
  const { businessId, conflicts, reason } = p;
  if (conflicts.length === 0) return;

  await prisma.appointment.updateMany({
    where: { businessId, id: { in: conflicts.map((a) => a.id) } },
    data: { status: "CANCELED" },
  });

  const biz = await prisma.business.findUnique({
    where: { id: businessId },
    select: { name: true, emailNotificationsEnabled: true, timezone: true },
  });
  if (!biz?.emailNotificationsEnabled) return;

  // Sin esperar los envíos.
  for (const appt of conflicts) {
    if (!appt.client.email) continue;
    sendAppointmentCanceled(appt.client.email, {
      clientName: appt.client.fullName,
      professionalName: appt.professional?.name ?? "",
      serviceName: appt.service.name,
      date: formatWaDate(appt.startAt, biz.timezone),
      time: formatWaTime(appt.startAt, biz.timezone),
      businessName: biz.name,
      reason,
    }).catch(() => {});
  }
}
