import type { AppointmentStatus } from "@prisma/client";
import jwt from "jsonwebtoken";
import { DateTime } from "luxon";
import request from "supertest";
import { beforeEach, expect, test, vi } from "vitest";
import app from "../src/app";
import { prisma } from "../src/db/prisma";
import { createBusinessUnavailability } from "../src/services/business.service";
import * as email from "../src/services/email.service";
import { professionalService } from "../src/services/professionals.service";
import { addMinutes, createBookingFixture, type BookingFixture } from "./helpers/fixtures";

const TZ = "America/Argentina/Buenos_Aires";

let fx: BookingFixture;
let date: string;
let canceled: ReturnType<typeof spyCanceled>;

const spyCanceled = () => vi.spyOn(email, "sendAppointmentCanceled").mockResolvedValue();
const ymd = (d: Date) => DateTime.fromJSDate(d, { zone: TZ }).toFormat("yyyy-MM-dd");

beforeEach(async () => {
  canceled = spyCanceled();
  fx = await createBookingFixture();
  date = ymd(fx.startAt);
});

function appointment(startAt: Date = fx.startAt, status: AppointmentStatus = "RESERVED", on = fx) {
  return prisma.appointment.create({
    data: {
      businessId: on.business.id,
      professionalId: on.professional.id,
      clientId: on.client.id,
      serviceId: on.service.id,
      startAt,
      endAt: addMinutes(startAt, 30),
      status,
    },
  });
}

const close = (extra: { date?: string; reason?: string; cancelConflicting?: boolean; conflictIds?: string[] } = {}) =>
  createBusinessUnavailability(fx.business.id, { date, ...extra });

const statusOf = async (id: string) => (await prisma.appointment.findUniqueOrThrow({ where: { id } })).status;
const closedDays = () => prisma.businessUnavailability.count({ where: { businessId: fx.business.id } });

test("cerrar un día con turnos y sin decidir: 409 con la lista, y no lo cierra", async () => {
  const appt = await appointment(fx.startAt, "DEPOSIT_PAID");

  await expect(close()).rejects.toMatchObject({
    status: 409,
    message: "CONFLICTING_APPOINTMENTS",
    conflicts: [{ id: appt.id, status: "DEPOSIT_PAID", client: { fullName: "Carla Cliente" } }],
  });
  expect(await closedDays()).toBe(0);
  expect(await statusOf(appt.id)).toBe("DEPOSIT_PAID");
  expect(canceled).not.toHaveBeenCalled();
});

test("cancelConflicting true: cierra, cancela y avisa por email", async () => {
  const appt = await appointment();

  await close({ cancelConflicting: true, reason: "Feriado" });

  expect(await closedDays()).toBe(1);
  expect(await statusOf(appt.id)).toBe("CANCELED");
  expect(canceled).toHaveBeenCalledTimes(1);
  expect(canceled).toHaveBeenCalledWith(
    "carla@test.com",
    expect.objectContaining({ time: "10:00", reason: "Feriado", professionalName: "Ana" })
  );
});

test("cancelConflicting false: cierra y no toca los turnos ni manda emails", async () => {
  const appt = await appointment();

  await close({ cancelConflicting: false });

  expect(await closedDays()).toBe(1);
  expect(await statusOf(appt.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();
});

test("un turno ya cancelado o completado no cuenta como conflicto", async () => {
  await appointment(fx.startAt, "CANCELED");
  await appointment(addMinutes(fx.startAt, 60), "COMPLETED");

  await close();

  expect(await closedDays()).toBe(1);
});

test("un turno que ya terminó no se lista ni se cancela", async () => {
  const past = DateTime.now().setZone(TZ).minus({ days: 1 }).set({ hour: 10, minute: 0 }).toJSDate();
  const appt = await appointment(past);

  await close({ date: ymd(past), cancelConflicting: true });

  expect(await statusOf(appt.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();
});

test("el turno de las 21:30 cuenta en su día argentino y no en el siguiente", async () => {
  const late = DateTime.fromJSDate(fx.startAt, { zone: TZ }).set({ hour: 21, minute: 30 });
  await appointment(late.toJSDate());

  await close({ date: ymd(late.plus({ days: 1 }).toJSDate()) });
  await expect(close()).rejects.toMatchObject({ message: "CONFLICTING_APPOINTMENTS" });
});

test("un turno de otro negocio no aparece ni se cancela", async () => {
  const other = await createBookingFixture();
  const appt = await appointment(other.startAt, "RESERVED", other);

  await close({ cancelConflicting: true });

  expect(await statusOf(appt.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();
});

test("día ya cerrado: DATE_ALREADY_CLOSED, sin lista de turnos", async () => {
  await close();
  await appointment();

  const error = await close().catch((e) => e);

  expect(error.message).toBe("DATE_ALREADY_CLOSED");
  expect(error.conflicts).toBeUndefined();
});

test("la ruta devuelve los turnos y acepta la decisión", async () => {
  vi.stubEnv("JWT_SECRET", "solo-para-tests");
  await prisma.business.update({ where: { id: fx.business.id }, data: { billingExempt: true } });
  const appt = await appointment();
  const token = jwt.sign({ userId: fx.owner.id, businessId: fx.business.id, role: "OWNER" }, "solo-para-tests");
  const post = (body: object) =>
    request(app).post("/business/unavailabilities").set("Authorization", `Bearer ${token}`).send(body);

  const blocked = await post({ date });
  expect(blocked.status).toBe(409);
  expect(blocked.body).toMatchObject({ error: "CONFLICTING_APPOINTMENTS", conflicts: [{ id: appt.id }] });

  const decided = await post({ date, cancelConflicting: true });
  expect(decided.status).toBe(201);
  expect(await statusOf(appt.id)).toBe("CANCELED");
});

test("bloquear a un profesional avisa la hora argentina", async () => {
  const appt = await appointment();

  await professionalService.createUnavailability({
    businessId: fx.business.id,
    professionalId: fx.professional.id,
    startAt: fx.startAt,
    endAt: addMinutes(fx.startAt, 60),
    cancelConflicting: true,
  });

  expect(await statusOf(appt.id)).toBe("CANCELED");
  expect(canceled).toHaveBeenCalledWith("carla@test.com", expect.objectContaining({ time: "10:00" }));
});

test("no cancela un turno que entró después de mostrar la lista: vuelve a preguntar", async () => {
  const seen = await appointment();
  const later = await appointment(addMinutes(fx.startAt, 60));

  await expect(close({ cancelConflicting: true, conflictIds: [seen.id] })).rejects.toMatchObject({
    status: 409,
    conflicts: [{ id: seen.id }, { id: later.id }],
  });
  expect(await closedDays()).toBe(0);
  expect(await statusOf(seen.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();

  await close({ cancelConflicting: true, conflictIds: [seen.id, later.id] });
  expect(await statusOf(later.id)).toBe("CANCELED");
});

test("al bloquear a un profesional tampoco cancela lo que no se mostró", async () => {
  const appt = await appointment();

  await expect(
    professionalService.createUnavailability({
      businessId: fx.business.id,
      professionalId: fx.professional.id,
      startAt: fx.startAt,
      endAt: addMinutes(fx.startAt, 60),
      cancelConflicting: true,
      conflictIds: [],
    })
  ).rejects.toMatchObject({ status: 409 });
  expect(await statusOf(appt.id)).toBe("RESERVED");
});

test("si falla la cancelación, el día no queda cerrado", async () => {
  await appointment();
  vi.spyOn(prisma.appointment, "updateMany").mockImplementation((() => Promise.reject(new Error("db"))) as never);

  await expect(close({ cancelConflicting: true })).rejects.toThrow();

  expect(await closedDays()).toBe(0);
  expect(canceled).not.toHaveBeenCalled();
});

test("un turno que ya empezó no se lista ni se cancela", async () => {
  const started = addMinutes(new Date(), -10);
  const appt = await appointment(started);

  await close({ date: ymd(started), cancelConflicting: true });

  expect(await statusOf(appt.id)).toBe("RESERVED");
});

const block = (extra: { startAt?: Date; endAt?: Date; cancelConflicting?: boolean } = {}) =>
  professionalService.createUnavailability({
    businessId: fx.business.id,
    professionalId: fx.professional.id,
    startAt: fx.startAt,
    endAt: addMinutes(fx.startAt, 60),
    ...extra,
  });

test("bloquear a un profesional no cancela lo que ya empezó o terminó", async () => {
  const done = await appointment(addMinutes(new Date(), -180));
  const inProgress = await appointment(addMinutes(new Date(), -10));

  await block({ startAt: addMinutes(new Date(), -240), endAt: addMinutes(new Date(), 60), cancelConflicting: true });

  expect(await statusOf(done.id)).toBe("RESERVED");
  expect(await statusOf(inProgress.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();
});

test("si falla el alta del bloqueo, no se cancela ni se avisa", async () => {
  const appt = await appointment();
  vi.spyOn(prisma.professionalUnavailability, "create").mockImplementation((() => Promise.reject(new Error("db"))) as never);

  await expect(block({ cancelConflicting: true })).rejects.toThrow();

  expect(await statusOf(appt.id)).toBe("RESERVED");
  expect(canceled).not.toHaveBeenCalled();
});

test("la lista dice a quién le va a llegar el aviso", async () => {
  await appointment();

  await expect(close()).rejects.toMatchObject({ conflicts: [{ willNotify: true }] });

  await prisma.client.update({ where: { id: fx.client.id }, data: { email: null } });
  await expect(close()).rejects.toMatchObject({ conflicts: [{ willNotify: false }] });

  await prisma.client.update({ where: { id: fx.client.id }, data: { email: "carla@test.com" } });
  await prisma.business.update({ where: { id: fx.business.id }, data: { emailNotificationsEnabled: false } });
  await expect(block()).rejects.toMatchObject({ conflicts: [{ willNotify: false }] });
});
