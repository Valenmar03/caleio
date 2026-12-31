import { DateTime } from "luxon";
import request from "supertest";
import { beforeEach, expect, test } from "vitest";
import app from "../src/app";
import { prisma } from "../src/db/prisma";
import { installDepositFakes } from "./helpers/deposits";
import { createBookingFixture, createPending, toLocalISO, type BookingFixture } from "./helpers/fixtures";

const TZ = "America/Argentina/Buenos_Aires";
const TAKEN = { error: "Ese horario ya no está disponible. Elegí otro, por favor.", code: "SLOT_TAKEN" };

let fx: BookingFixture;
let ip = 0;

beforeEach(async () => {
  installDepositFakes();
  fx = await createBookingFixture({ requiresDeposit: false });
  ip += 1; // Cada test con su propio cupo del límite público.
});

/** El día del turno de prueba, a la hora argentina pedida. */
const at = (hour: number, minute = 0) =>
  DateTime.fromJSDate(fx.startAt, { zone: TZ }).set({ hour, minute }).toJSDate();

function book(overrides: Record<string, unknown> = {}) {
  return request(app)
    .post(`/booking/${fx.business.slug}/appointments`)
    .set("X-Forwarded-For", `10.0.0.${ip}`)
    .send({
      serviceId: fx.service.id,
      professionalId: fx.professional.id,
      startAt: toLocalISO(fx.startAt),
      clientFullName: "Nueva Clienta",
      clientPhone: "1155556666",
      ...overrides,
    });
}

async function addProfessional(name: string) {
  const professional = await prisma.professional.create({ data: { businessId: fx.business.id, name } });
  await prisma.professionalService.create({
    data: { businessId: fx.business.id, professionalId: professional.id, serviceId: fx.service.id },
  });
  return professional;
}

test("5 reservas a la vez para el mismo horario: un solo turno", async () => {
  const responses = await Promise.all(Array.from({ length: 5 }, () => book()));

  expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  expect(responses.find((r) => r.status === 409)!.body).toEqual(TAKEN);
  expect(await prisma.appointment.count()).toBe(1);
});

test("asignación automática: nunca elige a quien no trabaja ese día", async () => {
  await addProfessional("Beto");

  for (let i = 0; i < 10; i++) {
    const startAt = toLocalISO(at(9 + Math.floor(i / 2), (i % 2) * 30));
    const res = await book({ professionalId: undefined, startAt });
    expect(res.status).toBe(201);
    expect(res.body.assignedProfessional.name).toBe("Ana");
  }
});

test("asignación automática: si nadie trabaja a esa hora, 409", async () => {
  const res = await book({ professionalId: undefined, startAt: toLocalISO(at(3)) });

  expect(res.status).toBe(409);
  expect(res.body).toEqual(TAKEN);
  expect(await prisma.appointment.count()).toBe(0);
});

test("profesional elegido fuera de su horario: 409", async () => {
  const res = await book({ startAt: toLocalISO(at(3)) });

  expect(res.status).toBe(409);
  expect(res.body).toEqual(TAKEN);
  expect(await prisma.appointment.count()).toBe(0);
});

test("día cerrado: 409, con y sin profesional elegido", async () => {
  const date = DateTime.fromJSDate(fx.startAt, { zone: TZ }).toFormat("yyyy-MM-dd");
  await prisma.businessUnavailability.create({ data: { businessId: fx.business.id, date } });

  for (const professionalId of [fx.professional.id, undefined]) {
    const res = await book({ professionalId });
    expect(res.status).toBe(409);
    expect(res.body).toEqual(TAKEN);
  }
  expect(await prisma.appointment.count()).toBe(0);
});

test("profesional bloqueado en ese horario: 409", async () => {
  await prisma.professionalUnavailability.create({
    data: { businessId: fx.business.id, professionalId: fx.professional.id, startAt: at(9), endAt: at(12) },
  });

  const res = await book();

  expect(res.status).toBe(409);
  expect(res.body).toEqual(TAKEN);
});

test("horario retenido por una seña sin pagar: 409", async () => {
  await createPending(fx);

  const res = await book();

  expect(res.status).toBe(409);
  expect(res.body).toEqual(TAKEN);
  expect(await prisma.appointment.count()).toBe(0);
});

test("profesional desactivado con la página abierta: 409", async () => {
  await prisma.professional.update({ where: { id: fx.professional.id }, data: { active: false } });

  const res = await book();

  expect(res.status).toBe(409);
  expect(res.body).toEqual(TAKEN);
});

test("servicio desactivado o no reservable online: 404 en español", async () => {
  for (const data of [{ active: false }, { active: true, bookableOnline: false }]) {
    await prisma.service.update({ where: { id: fx.service.id }, data });
    const res = await book();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Servicio no encontrado" });
  }
});

test("startAt en UTC cerca de medianoche usa el día argentino", async () => {
  await prisma.professionalSchedule.updateMany({
    where: { professionalId: fx.professional.id },
    data: { endTime: "23:00" },
  });

  const res = await book({ startAt: at(21, 30).toISOString() });

  expect(res.status).toBe(201);
});

test("una reserva rechazada no crea ni modifica al cliente", async () => {
  const res = await book({ clientPhone: fx.client.phone, startAt: toLocalISO(at(3)) });

  expect(res.status).toBe(409);
  const client = await prisma.client.findUniqueOrThrow({ where: { id: fx.client.id } });
  expect(client.fullName).toBe("Carla Cliente");
  expect(await prisma.client.count({ where: { businessId: fx.business.id } })).toBe(1);
});

/** Dos personas distintas que mandan el formulario a la vez. */
const bothAtOnce = (first: Record<string, unknown>, second: Record<string, unknown> = first) =>
  Promise.all([
    book({ ...first, clientPhone: "1111111111" }),
    book({ ...second, clientPhone: "2222222222" }),
  ]);

const statuses = (responses: { status: number }[]) => responses.map((r) => r.status).sort();

async function addService(requiresDeposit: boolean) {
  const service = await prisma.service.create({
    data: { businessId: fx.business.id, name: "Color", durationMin: 30, basePrice: 1000, requiresDeposit, depositPercent: 50 },
  });
  await prisma.professionalService.create({
    data: { businessId: fx.business.id, professionalId: fx.professional.id, serviceId: service.id },
  });
  return service;
}

test("dos señas a la vez para el mismo horario: un solo checkout", async () => {
  const service = await addService(true);

  for (const hour of [10, 11, 12, 13]) {
    const responses = await bothAtOnce({ serviceId: service.id, startAt: toLocalISO(at(hour)) });
    expect(statuses(responses)).toEqual([201, 409]);
    expect(responses.find((r) => r.status === 409)!.body).toEqual(TAKEN);
  }
  expect(await prisma.pendingBooking.count()).toBe(4);
});

test("una reserva sin seña no pisa a quien está empezando a pagar", async () => {
  const service = await addService(true);

  for (const hour of [10, 11, 12, 13]) {
    const startAt = toLocalISO(at(hour));
    const responses = await bothAtOnce({ serviceId: service.id, startAt }, { startAt });
    expect(statuses(responses)).toEqual([201, 409]);
  }
  expect((await prisma.pendingBooking.count()) + (await prisma.appointment.count())).toBe(4);
});

test("sin profesional elegido: si le ganan uno, se le asigna el otro libre", async () => {
  const beto = await addProfessional("Beto");
  await prisma.professionalSchedule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      businessId: fx.business.id, professionalId: beto.id, dayOfWeek, startTime: "09:00", endTime: "18:00",
    })),
  });

  for (let hour = 9; hour < 17; hour++) {
    const responses = await bothAtOnce({ professionalId: undefined, startAt: toLocalISO(at(hour)) });
    expect(statuses(responses)).toEqual([201, 201]);
  }
  const third = await book({ professionalId: undefined, startAt: toLocalISO(at(9)) });
  expect(third.status).toBe(409);
});
