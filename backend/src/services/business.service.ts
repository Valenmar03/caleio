import type { Prisma } from "@prisma/client";
import { DateTime } from "luxon";
import { prisma } from "../db/prisma";
import { normalizeSlug } from "./auth.service";
import { findConflicts, conflictsError, hasUnseen, markCanceled, notifyCanceled } from "./agendaConflicts.service";

/**
 * Campos del negocio que se devuelven al frontend.
 * NO incluye mpAccessToken ni waAccessToken: son credenciales write-only.
 * En su lugar se exponen los flags booleanos mpAccessTokenSet / waAccessTokenSet.
 */
const businessSelect = {
  id: true,
  name: true,
  slug: true,
  timezone: true,
  mpAccessToken: true,
  waPhoneNumberId: true,
  waAccessToken: true,
  waReminderHours: true,
  emailNotificationsEnabled: true,
  emailReminderHours: true,
  plan: true,
  subscriptionStatus: true,
  trialEndsAt: true,
  billingExempt: true,
  onboardingCompleted: true,
  address: true,
  logoUrl: true,
  whatsappPhone: true,
  bookingTheme: true,
  tagline: true,
  createdAt: true,
} as const;

type BusinessWithSecrets = Prisma.BusinessGetPayload<{ select: typeof businessSelect }>;

/** Reemplaza los tokens por flags booleanos antes de serializar la respuesta. */
function toSafeBusiness(business: BusinessWithSecrets) {
  const { mpAccessToken, waAccessToken, ...rest } = business;
  return {
    ...rest,
    mpAccessTokenSet: !!mpAccessToken,
    waAccessTokenSet: !!waAccessToken,
  };
}

export const businessService = {
  async getBusiness(businessId: string) {
    const business = await prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: businessSelect,
    });
    return toSafeBusiness(business);
  },

  async updateBusiness(
    businessId: string,
    data: {
      name?: string;
      slug?: string;
      timezone?: string;
      mpAccessToken?: string | null;
      waPhoneNumberId?: string | null;
      waAccessToken?: string | null;
      waReminderHours?: number | null;
      emailNotificationsEnabled?: boolean;
      emailReminderHours?: number | null;
      onboardingCompleted?: boolean;
      address?: string | null;
      whatsappPhone?: string | null;
      bookingTheme?: string | null;
      tagline?: string | null;
    }
  ) {
    const update: Record<string, unknown> = {};

    if (data.name !== undefined) {
      const trimmed = data.name.trim();
      if (!trimmed) throw Object.assign(new Error("El nombre no puede estar vacío"), { status: 400 });
      update.name = trimmed;
    }

    if (data.slug !== undefined) {
      const normalized = normalizeSlug(data.slug);
      if (!normalized) throw Object.assign(new Error("El slug no es válido"), { status: 400 });

      const existing = await prisma.business.findFirst({
        where: { slug: normalized, NOT: { id: businessId } },
      });
      if (existing) throw Object.assign(new Error("Ese slug ya está en uso"), { status: 409 });

      update.slug = normalized;
    }

    if (data.timezone !== undefined) update.timezone = data.timezone;
    if (data.mpAccessToken !== undefined) update.mpAccessToken = data.mpAccessToken ?? null;
    if (data.waPhoneNumberId !== undefined) update.waPhoneNumberId = data.waPhoneNumberId ?? null;
    if (data.waAccessToken !== undefined) update.waAccessToken = data.waAccessToken ?? null;
    if (data.waReminderHours !== undefined) update.waReminderHours = data.waReminderHours ?? null;
    if (data.emailNotificationsEnabled !== undefined) update.emailNotificationsEnabled = data.emailNotificationsEnabled;
    if (data.emailReminderHours !== undefined) update.emailReminderHours = data.emailReminderHours ?? null;
    if (data.onboardingCompleted !== undefined) update.onboardingCompleted = data.onboardingCompleted;
    if (data.address !== undefined) update.address = data.address ?? null;
    if (data.whatsappPhone !== undefined) update.whatsappPhone = data.whatsappPhone ?? null;
    if (data.bookingTheme !== undefined) update.bookingTheme = data.bookingTheme ?? "default";
    if (data.tagline !== undefined) update.tagline = data.tagline ?? null;

    const business = await prisma.business.update({
      where: { id: businessId },
      data: update,
      select: businessSelect,
    });

    return toSafeBusiness(business);
  },
};

export async function getBusinessUnavailabilities(businessId: string) {
  return prisma.businessUnavailability.findMany({
    where: { businessId },
    orderBy: { date: "asc" },
  });
}

export async function createBusinessUnavailability(
  businessId: string,
  data: { date: string; reason?: string | null; cancelConflicting?: boolean; conflictIds?: string[] }
) {
  const existing = await prisma.businessUnavailability.findUnique({
    where: { businessId_date: { businessId, date: data.date } },
  });
  if (existing) {
    throw Object.assign(new Error("DATE_ALREADY_CLOSED"), { status: 409 });
  }

  const { timezone } = await prisma.business.findUniqueOrThrow({
    where: { id: businessId },
    select: { timezone: true },
  });
  const day = DateTime.fromISO(data.date, { zone: timezone }).startOf("day");
  const inRange = await findConflicts({
    businessId,
    from: day.toJSDate(),
    to: day.plus({ days: 1 }).toJSDate(),
  });
  // Lo que ya empezó no se cancela ni se le avisa a nadie.
  const now = new Date();
  const conflicts = inRange.filter((a) => a.startAt > now);

  const { cancelConflicting } = data;
  if (conflicts.length > 0 && (cancelConflicting === undefined || (cancelConflicting && hasUnseen(conflicts, data.conflictIds)))) {
    throw conflictsError(conflicts);
  }

  const create = prisma.businessUnavailability.create({
    data: { businessId, date: data.date, reason: data.reason ?? null },
  });
  if (!cancelConflicting) return create;

  // Juntos: un día cerrado con los turnos sin cancelar no se podría reintentar.
  const [unavailability] = await prisma.$transaction([create, markCanceled(businessId, conflicts)]);
  await notifyCanceled({ businessId, conflicts, reason: data.reason ?? undefined });
  return unavailability;
}

export async function deleteBusinessUnavailability(businessId: string, id: string) {
  const record = await prisma.businessUnavailability.findFirst({
    where: { id, businessId },
  });
  if (!record) {
    throw Object.assign(new Error("Cierre no encontrado"), { status: 404 });
  }
  await prisma.businessUnavailability.delete({ where: { id } });
}
