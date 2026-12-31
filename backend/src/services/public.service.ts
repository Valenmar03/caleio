import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { ProfessionalService } from "./professionals.service";
import { AppointmentService, SLOT_TAKEN } from "./appointments.service";
import { findFreeProfessionals, isStillFree, slotTakenError } from "./publicSlot.service";
import { withProfessionalLock } from "./professionalLock";
import { confirmDepositPayment } from "./deposit.service";
import { CHECKOUT_MINUTES, createMPPreference } from "./mercadopago.service";
import { sendTemplate, formatWaDate, formatWaTime } from "./whatsapp.service";
import { sendAppointmentConfirmed, sendNewAppointmentOwner } from "./email.service";

function notFound(message: string) {
  const err = new Error(message) as Error & { status?: number };
  err.status = 404;
  return err;
}

const professionalService = new ProfessionalService();
const appointmentService = new AppointmentService();

/**
 * Devuelve el negocio CON sus credenciales (mpAccessToken, waAccessToken).
 * Uso exclusivamente interno: nunca serializar el resultado en una respuesta HTTP.
 * Para responderle al cliente, usar getPublicBusinessInfo().
 */
async function getBusinessWithSecretsBySlug(slug: string) {
  const business = await prisma.business.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      mpAccessToken: true,
      waPhoneNumberId: true,
      waAccessToken: true,
      emailNotificationsEnabled: true,
      address: true,
      logoUrl: true,
      whatsappPhone: true,
      bookingTheme: true,
      tagline: true,
    },
  });
  if (!business) throw notFound("Business not found");
  return business;
}

/** Campos seguros para exponer en la ruta pública GET /booking/:slug/info. */
export async function getPublicBusinessInfo(slug: string) {
  const business = await getBusinessWithSecretsBySlug(slug);

  return {
    id: business.id,
    name: business.name,
    slug: business.slug,
    timezone: business.timezone,
    address: business.address,
    logoUrl: business.logoUrl,
    whatsappPhone: business.whatsappPhone,
    bookingTheme: business.bookingTheme,
    tagline: business.tagline,
    acceptsOnlinePayments: !!business.mpAccessToken,
  };
}

export async function getPublicServices(slug: string) {
  const business = await getBusinessWithSecretsBySlug(slug);
  return prisma.service.findMany({
    where: { businessId: business.id, active: true, bookableOnline: true },
    select: {
      id: true,
      name: true,
      icon: true,
      description: true,
      durationMin: true,
      basePrice: true,
      requiresDeposit: true,
      depositPercent: true,
      allowClientChooseProfessional: true,
    },
    orderBy: { name: "asc" },
  });
}

export async function getPublicProfessionals(slug: string, serviceId?: string) {
  const business = await getBusinessWithSecretsBySlug(slug);

  if (serviceId) {
    const links = await prisma.professionalService.findMany({
      where: {
        serviceId,
        professional: { businessId: business.id, active: true },
      },
      include: {
        professional: { select: { id: true, name: true, color: true } },
      },
    });
    return links.map((l) => l.professional);
  }

  return prisma.professional.findMany({
    where: { businessId: business.id, active: true },
    select: { id: true, name: true, color: true },
    orderBy: { name: "asc" },
  });
}

export async function getPublicAvailability(
  slug: string,
  professionalId: string,
  date: string,
  serviceId: string
) {
  const business = await getBusinessWithSecretsBySlug(slug);
  const result = await professionalService.getAvailability({
    businessId: business.id,
    professionalId,
    date,
    serviceId,
  });
  const now = new Date();
  result.slots = result.slots.filter((s) => new Date(s.startAt) > now);
  return result;
}

export async function getPublicAggregatedAvailability(
  slug: string,
  date: string,
  serviceId: string
) {
  const business = await getBusinessWithSecretsBySlug(slug);

  const links = await prisma.professionalService.findMany({
    where: {
      serviceId,
      professional: { businessId: business.id, active: true },
    },
    select: { professionalId: true },
  });

  if (links.length === 0) return { slots: [] };

  const results = await Promise.allSettled(
    links.map(({ professionalId }) =>
      professionalService.getAvailability({
        businessId: business.id,
        professionalId,
        date,
        serviceId,
      })
    )
  );

  const slotMap = new Map<string, { startAt: string; endAt: string; label: string }>();
  for (const result of results) {
    if (result.status === "fulfilled") {
      for (const slot of result.value.slots) {
        if (!slotMap.has(slot.startAt)) {
          slotMap.set(slot.startAt, slot);
        }
      }
    }
  }

  const now = new Date();
  const slots = Array.from(slotMap.values())
    .filter((s) => new Date(s.startAt) > now)
    .sort((a, b) => a.startAt.localeCompare(b.startAt));

  return { slots };
}

export async function createPublicAppointment(
  slug: string,
  data: {
    serviceId: string;
    professionalId?: string;
    startAt: string;
    clientFullName: string;
    clientPhone: string;
    clientEmail?: string;
  }
) {
  const business = await getBusinessWithSecretsBySlug(slug);
  const { serviceId, startAt, clientFullName, clientPhone, clientEmail } = data;

  const startDate = new Date(startAt);
  if (startDate <= new Date()) {
    const err = new Error("No se pueden agendar turnos en el pasado") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const service = await prisma.service.findFirst({
    where: { id: serviceId, businessId: business.id, active: true, bookableOnline: true },
    select: { id: true, name: true, basePrice: true, requiresDeposit: true, depositPercent: true, durationMin: true },
  });

  if (!service) {
    const err = new Error("Servicio no encontrado") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  // ── Profesional: el elegido o, si no eligió, uno de los que tienen libre ese horario ──
  const candidateIds = data.professionalId
    ? [data.professionalId]
    : (
        await prisma.professionalService.findMany({
          where: { serviceId, professional: { businessId: business.id, active: true } },
          select: { professionalId: true },
        })
      ).map((link) => link.professionalId);

  const free = await findFreeProfessionals({
    businessId: business.id,
    serviceId,
    startAt: startDate,
    timezone: business.timezone,
    professionalIds: candidateIds,
  });
  if (free.length === 0) throw slotTakenError();
  const endDate = new Date(startDate.getTime() + service.durationMin * 60_000);

  // ── Client upsert ─────────────────────────────────────────────────────────
  // En un solo paso: dos reservas a la vez con el mismo teléfono no pueden chocar.
  const client = await prisma.client.upsert({
    where: { businessId_phone: { businessId: business.id, phone: clientPhone } },
    create: {
      businessId: business.id,
      fullName: clientFullName,
      phone: clientPhone,
      email: clientEmail ?? null,
    },
    update: { fullName: clientFullName, email: clientEmail ?? undefined },
  });

  const needsDeposit = !!(business.mpAccessToken && service.requiresDeposit && service.depositPercent);

  // En orden al azar: si a uno se lo ganan, se prueba con el siguiente libre.
  const shuffled = free
    .map((id) => ({ id, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map((item) => item.id);

  /** Ocupa el horario con el primero que lo siga teniendo libre. */
  async function claim<T>(write: (tx: Prisma.TransactionClient, professionalId: string) => Promise<T>) {
    for (const professionalId of shuffled) {
      const result = await withProfessionalLock(professionalId, async (tx) => {
        const slot = { businessId: business.id, professionalId, startAt: startDate, endAt: endDate };
        return (await isStillFree(tx, slot)) ? { professionalId, value: await write(tx, professionalId) } : null;
      });
      if (result) return result;
    }
    throw slotTakenError();
  }

  if (needsDeposit) {
    const depositAmount = Math.round(Number(service.basePrice) * service.depositPercent! / 100);

    const { value: pending } = await claim((tx, professionalId) =>
      tx.pendingBooking.create({
        data: {
          businessId: business.id,
          professionalId,
          clientId: client.id,
          serviceId,
          startAt: startDate,
          depositAmount,
        },
      })
    );

    // Fuera del lock: la llamada a MercadoPago puede tardar.
    const { checkoutUrl } = await createMPPreference({
      accessToken: business.mpAccessToken!,
      pendingBookingId: pending.id,
      serviceName: service.name,
      depositAmount,
      slug,
      expiresAt: new Date(pending.createdAt.getTime() + CHECKOUT_MINUTES * 60_000),
      timezone: business.timezone,
    }).catch(async (err) => {
      // Sin checkout no hay forma de pagar: se libera el horario.
      await prisma.pendingBooking.delete({ where: { id: pending.id } });
      throw err;
    });

    return { pendingBookingId: pending.id, checkoutUrl, depositAmount };
  }

  // Los avisos salen de acá, no de create(), para no mandarlos dos veces.
  const { professionalId, value: appointment } = await claim(async (tx, professionalId) => {
    const created = await appointmentService.create(
      { businessId: business.id, professionalId, clientId: client.id, serviceId, startAt },
      { db: tx, notifyClient: false }
    );
    return created.appointment;
  }).catch((err) => {
    // Los bloqueos se cargan sin el lock: si entró uno recién, es el mismo "ese horario no va".
    if (err?.code === SLOT_TAKEN) throw slotTakenError();
    throw err;
  });

  const assignedProfessional = await prisma.professional
    .findUnique({ where: { id: professionalId }, select: { id: true, name: true, color: true } });

  const professionalName = assignedProfessional?.name ?? "";
  const dateStr = formatWaDate(new Date(startAt), business.timezone);
  const timeStr = formatWaTime(new Date(startAt), business.timezone);

  // WA al cliente
  if (business.waAccessToken && business.waPhoneNumberId && client.phone) {
    sendTemplate({
      accessToken: business.waAccessToken,
      phoneNumberId: business.waPhoneNumberId,
      to: client.phone,
      templateName: "turno_confirmado",
      variables: [client.fullName, service.name, professionalName, dateStr, timeStr, business.name],
    }).catch(() => {});
  }

  // WA + email al dueño
  prisma.user
    .findFirst({ where: { businessId: business.id, role: "OWNER" }, select: { phone: true, email: true } })
    .then((owner) => {
      if (!owner) return;
      if (owner.phone && business.waAccessToken && business.waPhoneNumberId) {
        sendTemplate({
          accessToken: business.waAccessToken,
          phoneNumberId: business.waPhoneNumberId,
          to: owner.phone,
          templateName: "nuevo_turno_negocio",
          variables: [client.fullName, service.name, professionalName, dateStr, timeStr],
        });
      }
      if (owner.email && business.emailNotificationsEnabled) {
        sendNewAppointmentOwner(owner.email, {
          clientName: client.fullName,
          professionalName,
          serviceName: service.name,
          date: dateStr,
          time: timeStr,
          businessName: business.name,
        });
      }
    })
    .catch(() => {});

  // Email al cliente
  if (business.emailNotificationsEnabled && client.email) {
    sendAppointmentConfirmed(client.email, {
      clientName: client.fullName,
      professionalName,
      serviceName: service.name,
      date: dateStr,
      time: timeStr,
      businessName: business.name,
    });
  }

  return { appointment, assignedProfessional };
}

export async function confirmPublicPayment(slug: string, pendingBookingId: string, paymentId: string) {
  const business = await getBusinessWithSecretsBySlug(slug);

  const pending = await prisma.pendingBooking.findFirst({
    where: { id: pendingBookingId, businessId: business.id },
    select: { id: true },
  });
  if (!pending) throw notFound("Reserva pendiente no encontrada");

  const result = await confirmDepositPayment(pending.id, paymentId);
  return { ok: result.outcome === "CONFIRMED", ...result };
}
