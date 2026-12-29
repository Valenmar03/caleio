import { DateTime } from "luxon";
import type { PendingBooking, Prisma } from "@prisma/client";
import { prisma } from "../../src/db/prisma";

const TZ = "America/Argentina/Buenos_Aires";

export const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60_000);
export const minutesAgo = (minutes: number) => addMinutes(new Date(), -minutes);

/** El mismo formato que devuelve la disponibilidad y manda el navegador. */
export const toLocalISO = (date: Date) => DateTime.fromJSDate(date, { zone: TZ }).toISO()!;

export type BookingFixture = Awaited<ReturnType<typeof createBookingFixture>>;

let sequence = 0;

export async function createBookingFixture(
  overrides: { depositPercent?: number; clientEmail?: string | null; requiresDeposit?: boolean } = {}
) {
  const n = `${process.pid}-${++sequence}`;
  const business = await prisma.business.create({
    data: { name: "Estética Test", slug: `estetica-${n}`, mpAccessToken: "TEST-token" },
  });
  const owner = await prisma.user.create({
    data: { businessId: business.id, email: `owner-${n}@test.com`, passwordHash: "x", role: "OWNER" },
  });
  const professional = await prisma.professional.create({ data: { businessId: business.id, name: "Ana" } });
  const service = await prisma.service.create({
    data: {
      businessId: business.id,
      name: "Corte",
      durationMin: 30,
      basePrice: 1000,
      requiresDeposit: overrides.requiresDeposit ?? true,
      depositPercent: overrides.depositPercent ?? 50,
    },
  });
  await prisma.professionalService.create({
    data: { businessId: business.id, professionalId: professional.id, serviceId: service.id },
  });
  await prisma.professionalSchedule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      businessId: business.id,
      professionalId: professional.id,
      dayOfWeek,
      startTime: "09:00",
      endTime: "18:00",
    })),
  });
  const client = await prisma.client.create({
    data: {
      businessId: business.id,
      fullName: "Carla Cliente",
      phone: "1133334444",
      email: overrides.clientEmail === undefined ? "carla@test.com" : overrides.clientEmail,
    },
  });
  const startAt = DateTime.now().setZone(TZ).plus({ days: 3 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 }).toJSDate();

  return { business, owner, professional, service, client, startAt };
}

export function createPending(
  fx: BookingFixture,
  overrides: Partial<Prisma.PendingBookingUncheckedCreateInput> = {}
): Promise<PendingBooking> {
  return prisma.pendingBooking.create({
    data: {
      businessId: fx.business.id,
      professionalId: fx.professional.id,
      clientId: fx.client.id,
      serviceId: fx.service.id,
      startAt: fx.startAt,
      depositAmount: 500,
      ...overrides,
    },
  });
}
