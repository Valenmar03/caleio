import type { PendingBooking } from "@prisma/client";
import { prisma } from "../db/prisma";
import { AppointmentService } from "./appointments.service";
import { getMPPayment, MP_IN_PROCESS_STATUSES, type MPPayment } from "./mercadopago.service";
import { sendTemplate, formatWaDate, formatWaTime } from "./whatsapp.service";
import {
  sendAppointmentConfirmed,
  sendNewAppointmentOwner,
  sendDepositReviewOwner,
  sendDepositReviewClient,
} from "./email.service";

export type DepositResult =
  | { outcome: "CONFIRMED"; appointmentId: string }
  | { outcome: "PROCESSING" }
  | { outcome: "REJECTED" }
  | { outcome: "NEEDS_REVIEW" };

/** reviewReason de una seña que se aprobó cuando el horario ya había pasado. */
const REASON_PAST = "PAST";

const appointmentService = new AppointmentService();

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

/**
 * Resuelve una reserva pendiente según el estado real del pago en MercadoPago.
 * La llaman el aviso de MercadoPago, el regreso del navegador y el proceso
 * periódico: llamarla varias veces da el mismo resultado y crea un solo turno.
 */
export async function confirmDepositPayment(pendingBookingId: string, paymentId: string): Promise<DepositResult> {
  const pending = await prisma.pendingBooking.findUnique({ where: { id: pendingBookingId } });
  if (!pending) throw httpError(404, "Reserva pendiente no encontrada");

  const business = await prisma.business.findUnique({
    where: { id: pending.businessId },
    select: { mpAccessToken: true },
  });
  if (!business?.mpAccessToken) throw httpError(400, "Pagos no configurados");

  const payment = await getMPPayment(business.mpAccessToken, paymentId);
  if (payment.external_reference !== pending.id) throw httpError(400, "Referencia de pago inválida");

  const { result, changed } = await applyPayment(pending, paymentId, payment);

  // Las notificaciones salen con la transacción ya confirmada, y solo desde la
  // llamada que cambió el estado.
  if (changed && result.outcome === "CONFIRMED") {
    notifyConfirmed(pending).catch((err) => console.error(`[deposit] aviso de turno, reserva ${pending.id}:`, err));
  }
  if (changed && result.outcome === "NEEDS_REVIEW") {
    notifyDepositReview(pending.id).catch((err) => console.error(`[deposit] aviso de revisión, reserva ${pending.id}:`, err));
  }

  return result;
}

function applyPayment(
  pending: PendingBooking,
  paymentId: string,
  payment: MPPayment
): Promise<{ result: DepositResult; changed: boolean }> {
  return prisma.$transaction(
    async (tx) => {
      // Ordena todas las señas del mismo profesional, incluidas dos para el mismo horario.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pending.professionalId}))`;
      const current = await tx.pendingBooking.findUniqueOrThrow({ where: { id: pending.id } });

      // CONFIRMED y NEEDS_REVIEW son finales.
      if (current.status === "CONFIRMED") {
        return { result: { outcome: "CONFIRMED", appointmentId: current.appointmentId! }, changed: false };
      }
      if (current.status === "NEEDS_REVIEW") {
        return { result: { outcome: "NEEDS_REVIEW" }, changed: false };
      }

      const update = (data: Parameters<typeof tx.pendingBooking.update>[0]["data"]) =>
        tx.pendingBooking.update({ where: { id: current.id }, data });

      const needsReview = async (reviewReason: string) => {
        await update({ status: "NEEDS_REVIEW", paymentId, reviewReason });
        return { result: { outcome: "NEEDS_REVIEW" as const }, changed: true };
      };

      if (payment.status === "approved") {
        if (current.startAt <= new Date()) return needsReview(REASON_PAST);

        let appointmentId: string;
        try {
          const { appointment } = await appointmentService.create(
            {
              businessId: current.businessId,
              professionalId: current.professionalId,
              clientId: current.clientId,
              serviceId: current.serviceId,
              startAt: current.startAt.toISOString(),
              depositAmount: payment.transaction_amount,
              depositMethod: "MERCADOPAGO",
            },
            { db: tx, notifyClient: false }
          );
          appointmentId = appointment.id;
        } catch (err) {
          // Solo los rechazos de la agenda van a revisión; una falla de la base revierte todo.
          const e = err as Error & { status?: number };
          if (e.status !== 400) throw err;
          return needsReview(e.message);
        }

        await update({ status: "CONFIRMED", paymentId, appointmentId });
        return { result: { outcome: "CONFIRMED", appointmentId }, changed: true };
      }

      if (MP_IN_PROCESS_STATUSES.includes(payment.status)) {
        if (current.status === "PENDING") await update({ status: "PROCESSING", paymentId });
        return { result: { outcome: "PROCESSING" }, changed: false };
      }

      // Rechazado o cancelado: se libera solo si era el pago que se estaba esperando.
      if (current.status === "PROCESSING" && current.paymentId === paymentId) {
        await update({ status: "PENDING", paymentId: null });
      }
      return { result: { outcome: "REJECTED" }, changed: false };
    },
    { maxWait: 10_000, timeout: 15_000 }
  );
}

async function loadNotificationData(pending: PendingBooking) {
  const [business, client, service, professional, owner] = await Promise.all([
    prisma.business.findUniqueOrThrow({
      where: { id: pending.businessId },
      select: {
        name: true,
        timezone: true,
        waAccessToken: true,
        waPhoneNumberId: true,
        emailNotificationsEnabled: true,
      },
    }),
    prisma.client.findUnique({ where: { id: pending.clientId } }),
    prisma.service.findUnique({ where: { id: pending.serviceId }, select: { name: true } }),
    prisma.professional.findUnique({ where: { id: pending.professionalId }, select: { name: true } }),
    prisma.user.findFirst({
      where: { businessId: pending.businessId, role: "OWNER" },
      select: { phone: true, email: true },
    }),
  ]);

  const appointment = {
    clientName: client?.fullName ?? "",
    professionalName: professional?.name ?? "",
    serviceName: service?.name ?? "",
    date: formatWaDate(pending.startAt, business.timezone),
    time: formatWaTime(pending.startAt, business.timezone),
    businessName: business.name,
  };

  return { business, client, owner, appointment };
}

async function notifyConfirmed(pending: PendingBooking) {
  const { business, client, owner, appointment } = await loadNotificationData(pending);
  const { clientName, serviceName, professionalName, date, time, businessName } = appointment;

  if (business.waAccessToken && business.waPhoneNumberId) {
    const wa = { accessToken: business.waAccessToken, phoneNumberId: business.waPhoneNumberId };
    if (client?.phone) {
      sendTemplate({
        ...wa,
        to: client.phone,
        templateName: "turno_confirmado",
        variables: [clientName, serviceName, professionalName, date, time, businessName],
      }).catch(() => {});
    }
    if (owner?.phone) {
      sendTemplate({
        ...wa,
        to: owner.phone,
        templateName: "nuevo_turno_negocio",
        variables: [clientName, serviceName, professionalName, date, time],
      }).catch(() => {});
    }
  }

  if (business.emailNotificationsEnabled) {
    if (client?.email) sendAppointmentConfirmed(client.email, appointment);
    if (owner?.email) sendNewAppointmentOwner(owner.email, appointment);
  }
}

/**
 * Avisa que una seña cobrada quedó sin turno. Se envía una sola vez: la reserva
 * se marca antes de enviar y la marca se deshace si falla el email al dueño,
 * para que el proceso periódico lo reintente.
 */
export async function notifyDepositReview(pendingBookingId: string): Promise<void> {
  const claim = await prisma.pendingBooking.updateMany({
    where: { id: pendingBookingId, status: "NEEDS_REVIEW", ownerNotifiedAt: null },
    data: { ownerNotifiedAt: new Date() },
  });
  if (claim.count !== 1) return;

  try {
    const pending = await prisma.pendingBooking.findUniqueOrThrow({ where: { id: pendingBookingId } });
    const { business, client, owner, appointment } = await loadNotificationData(pending);

    if (owner?.email) {
      // Se envía aunque el negocio tenga las notificaciones apagadas: hay plata de por medio.
      await sendDepositReviewOwner(owner.email, {
        ...appointment,
        clientPhone: client?.phone ?? "",
        amount: pending.depositAmount,
        paymentId: pending.paymentId!,
        past: pending.reviewReason === REASON_PAST,
      });
    } else {
      console.error(`[deposit] seña sin turno y sin email del dueño, reserva ${pendingBookingId}`);
    }

    if (business.emailNotificationsEnabled && client?.email) {
      await sendDepositReviewClient(client.email, appointment);
    }
  } catch (err) {
    await prisma.pendingBooking.update({ where: { id: pendingBookingId }, data: { ownerNotifiedAt: null } });
    console.error(`[deposit] no se pudo avisar la seña sin turno, reserva ${pendingBookingId}:`, err);
  }
}
