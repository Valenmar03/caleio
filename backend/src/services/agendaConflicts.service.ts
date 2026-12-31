import { prisma } from "../db/prisma";
import { sendAppointmentCanceled } from "./email.service";
import { formatWaDate, formatWaTime } from "./whatsapp.service";

/** Turnos que quedan adentro de un rango en el que el local o el profesional no van a atender. */
export async function findConflicts(p: { businessId: string; professionalId?: string; from: Date; to: Date }) {
  const { emailNotificationsEnabled } = await prisma.business.findUniqueOrThrow({
    where: { id: p.businessId },
    select: { emailNotificationsEnabled: true },
  });

  const appointments = await prisma.appointment.findMany({
    where: {
      businessId: p.businessId,
      professionalId: p.professionalId,
      status: { in: ["PENDING_PAYMENT", "RESERVED", "DEPOSIT_PAID"] },
      // Lo que ya empezó no se cancela ni se le avisa a nadie.
      startAt: { lt: p.to, gt: new Date() },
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

  return appointments.map((appt) => ({
    ...appt,
    willNotify: emailNotificationsEnabled && !!appt.client.email,
  }));
}

export type AgendaConflict = Awaited<ReturnType<typeof findConflicts>>[number];

/** Corta el alta hasta que el local decida qué hacer con los turnos. */
export function conflictsError(conflicts: AgendaConflict[]) {
  const err = new Error("CONFLICTING_APPOINTMENTS") as Error & { status: number; conflicts: AgendaConflict[] };
  err.status = 409;
  err.conflicts = conflicts;
  return err;
}

/** Si entre que se mostró la lista y se confirmó entró otro turno, hay que volver a preguntar. */
export function hasUnseen(conflicts: AgendaConflict[], seenIds?: string[]) {
  return !!seenIds && conflicts.some((a) => !seenIds.includes(a.id));
}

export function markCanceled(businessId: string, conflicts: AgendaConflict[]) {
  return prisma.appointment.updateMany({
    where: { businessId, id: { in: conflicts.map((a) => a.id) } },
    data: { status: "CANCELED" },
  });
}

export async function notifyCanceled(p: { businessId: string; conflicts: AgendaConflict[]; reason?: string }) {
  const { businessId, conflicts, reason } = p;
  if (conflicts.length === 0) return;

  const biz = await prisma.business.findUnique({
    where: { id: businessId },
    select: { name: true, timezone: true },
  });
  if (!biz) return;

  // Sin esperar los envíos.
  for (const appt of conflicts) {
    if (!appt.willNotify || !appt.client.email) continue;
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
