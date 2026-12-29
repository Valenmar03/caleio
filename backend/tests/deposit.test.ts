import type { PendingBooking } from "@prisma/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "../src/db/prisma";
import { AppointmentService } from "../src/services/appointments.service";
import { confirmDepositPayment } from "../src/services/deposit.service";
import { confirmPublicPayment, createPublicAppointment } from "../src/services/public.service";
import { installDepositFakes, occupySlot, reload } from "./helpers/deposits";
import { createBookingFixture, createPending, minutesAgo, toLocalISO, type BookingFixture } from "./helpers/fixtures";

let fx: BookingFixture;
let pending: PendingBooking;
let fakes: ReturnType<typeof installDepositFakes>;

beforeEach(async () => {
  fakes = installDepositFakes();
  fx = await createBookingFixture();
  pending = await createPending(fx);
});

const approve = (id: string, p = pending) => fakes.setPayment(id, "approved", p);

describe("confirmar una seña", () => {
  test("aprobado: crea el turno con la seña", async () => {
    approve("1");
    const result = await confirmDepositPayment(pending.id, "1");
    const appointment = await prisma.appointment.findFirstOrThrow();
    expect(result).toEqual({ outcome: "CONFIRMED", appointmentId: appointment.id });
    expect(appointment).toMatchObject({ status: "DEPOSIT_PAID", depositMethod: "MERCADOPAGO" });
    expect(Number(appointment.depositAmount)).toBe(500);
    expect(await reload(pending)).toMatchObject({ status: "CONFIRMED", paymentId: "1", appointmentId: appointment.id });
  });

  test("tres confirmaciones a la vez: un turno y un email a cada uno", async () => {
    approve("1");
    const results = await Promise.all([1, 2, 3].map(() => confirmDepositPayment(pending.id, "1")));
    expect(new Set(results.map((r) => (r as { appointmentId: string }).appointmentId)).size).toBe(1);
    expect(await prisma.appointment.count()).toBe(1);
    await vi.waitFor(() => expect(fakes.mails.owner).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fakes.mails.owner).toHaveBeenCalledTimes(1);
    expect(fakes.mails.client).toHaveBeenCalledTimes(1);
  });

  test("en proceso y después aprobado", async () => {
    fakes.setPayment("1", "in_process", pending);
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "PROCESSING" });
    expect(await reload(pending)).toMatchObject({ status: "PROCESSING", paymentId: "1" });
    approve("1");
    expect((await confirmDepositPayment(pending.id, "1")).outcome).toBe("CONFIRMED");
  });

  test("en proceso y después rechazado: vuelve a PENDING", async () => {
    fakes.setPayment("1", "in_process", pending);
    await confirmDepositPayment(pending.id, "1");
    fakes.setPayment("1", "rejected", pending);
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "REJECTED" });
    expect(await reload(pending)).toMatchObject({ status: "PENDING", paymentId: null });
  });

  test("un rechazo de otro intento no toca un turno confirmado", async () => {
    approve("1");
    await confirmDepositPayment(pending.id, "1");
    fakes.setPayment("2", "rejected", pending);
    expect((await confirmDepositPayment(pending.id, "2")).outcome).toBe("CONFIRMED");
    expect((await reload(pending)).status).toBe("CONFIRMED");
  });

  test("horario ocupado: a revisión, sin turno nuevo, y avisa una vez", async () => {
    await occupySlot(fx);
    approve("1");
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "NEEDS_REVIEW", slotTaken: true });
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "NEEDS_REVIEW", slotTaken: true });
    expect(await prisma.appointment.count()).toBe(1);
    await vi.waitFor(() => expect(fakes.mails.reviewClient).toHaveBeenCalledTimes(1));
    expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(1);
    expect(fakes.mails.reviewOwner.mock.calls[0][0]).toBe(fx.owner.email);
    expect(fakes.mails.reviewOwner.mock.calls[0][1]).toMatchObject({
      clientPhone: fx.client.phone,
      amount: 500,
      paymentId: "1",
      reason: "SLOT_TAKEN",
    });
  });

  test("con las notificaciones apagadas se avisa al dueño pero no al cliente", async () => {
    await prisma.business.update({ where: { id: fx.business.id }, data: { emailNotificationsEnabled: false } });
    await occupySlot(fx);
    approve("1");
    await confirmDepositPayment(pending.id, "1");
    await vi.waitFor(() => expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fakes.mails.reviewClient).not.toHaveBeenCalled();
  });

  test("dos señas pagadas para el mismo horario: una confirmada y otra a revisión", async () => {
    const other = await createPending(fx);
    approve("1");
    approve("2", other);
    const results = await Promise.all([confirmDepositPayment(pending.id, "1"), confirmDepositPayment(other.id, "2")]);
    expect(results.map((r) => r.outcome).sort()).toEqual(["CONFIRMED", "NEEDS_REVIEW"]);
    expect(await prisma.appointment.count()).toBe(1);
  });

  test("el horario ya pasó: a revisión", async () => {
    const late = await createPending(fx, { startAt: minutesAgo(60) });
    approve("1", late);
    expect(await confirmDepositPayment(late.id, "1")).toEqual({ outcome: "NEEDS_REVIEW", slotTaken: true });
    expect((await reload(late)).reviewReason).toBe("PAST");
    expect(await prisma.appointment.count()).toBe(0);
  });

  test("referencia de otra reserva: 400", async () => {
    fakes.mp.payments.set("9", { status: "approved", transaction_amount: 500, external_reference: "otra" });
    await expect(confirmDepositPayment(pending.id, "9")).rejects.toMatchObject({ status: 400 });
  });

  test("reserva inexistente: 404", async () => {
    await expect(confirmDepositPayment("no-existe", "1")).rejects.toMatchObject({ status: 404 });
  });

  test("slug de otro negocio: 404", async () => {
    const other = await createBookingFixture();
    approve("1");
    await expect(confirmPublicPayment(other.business.slug, pending.id, "1")).rejects.toMatchObject({ status: 404 });
  });

  test("desde el navegador: responde ok con el resultado, y recargar da lo mismo", async () => {
    approve("1");
    const first = await confirmPublicPayment(fx.business.slug, pending.id, "1");
    expect(first).toMatchObject({ ok: true, outcome: "CONFIRMED" });
    expect(await confirmPublicPayment(fx.business.slug, pending.id, "1")).toEqual(first);
  });
});

describe("turnos encimados", () => {
  const ROUNDS = 15;
  const slot = (i: number) => new Date(fx.startAt.getTime() + i * 24 * 3_600_000);
  const otherClient = () =>
    prisma.client.create({ data: { businessId: fx.business.id, fullName: "Otra Persona", phone: "1100000000" } });
  const input = (clientId: string, startAt: Date) => ({
    businessId: fx.business.id,
    professionalId: fx.professional.id,
    clientId,
    serviceId: fx.service.id,
    startAt: startAt.toISOString(),
  });
  const overlaps = async () => {
    const all = await prisma.appointment.findMany();
    return all.length - new Set(all.map((a) => a.startAt.getTime())).size;
  };

  test("seña y agenda a la vez: un solo turno por horario", async () => {
    const other = await otherClient();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await createPending(fx, { startAt: slot(i) });
      approve(`${100 + i}`, p);
      await Promise.allSettled([
        confirmDepositPayment(p.id, `${100 + i}`),
        new AppointmentService().create(input(other.id, slot(i))),
      ]);
    }
    expect(await overlaps()).toBe(0);
  });

  test("dos cargas desde la agenda a la vez: un solo turno", async () => {
    const other = await otherClient();
    const service = new AppointmentService();
    for (let i = 0; i < ROUNDS; i++) {
      await Promise.allSettled([service.create(input(fx.client.id, slot(i))), service.create(input(other.id, slot(i)))]);
    }
    expect(await overlaps()).toBe(0);
  });

  test.each(["update", "reschedule"] as const)("mover un turno (%s) mientras entra una seña", async (method) => {
    const other = await otherClient();
    const service = new AppointmentService();
    for (let i = 0; i < ROUNDS; i++) {
      const { appointment } = await service.create(input(other.id, new Date(slot(i).getTime() + 2 * 3_600_000)));
      const p = await createPending(fx, { startAt: slot(i) });
      approve(`${100 + i}`, p);
      const move =
        method === "update"
          ? service.update({ ...input(other.id, slot(i)), appointmentId: appointment.id })
          : service.reschedule({ businessId: fx.business.id, appointmentId: appointment.id, startAt: slot(i).toISOString() });
      await Promise.allSettled([confirmDepositPayment(p.id, `${100 + i}`), move]);
    }
    expect(await overlaps()).toBe(0);
  });
});

describe("el negocio ya cargó el turno de ese cliente", () => {
  test.each([
    ["sin seña registrada", 0, "ALREADY_BOOKED"],
    ["con seña registrada", 500, "ALREADY_PAID"],
  ])("%s: no le escribe al cliente y le avisa al dueño", async (_name, depositAmount, reason) => {
    await occupySlot(fx, { sameClient: true, depositAmount });
    approve("1");
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "NEEDS_REVIEW", slotTaken: false });
    await vi.waitFor(() => expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fakes.mails.reviewOwner.mock.calls[0][1]).toMatchObject({ reason });
    expect(fakes.mails.reviewClient).not.toHaveBeenCalled();
    expect(await prisma.appointment.count()).toBe(1);
  });
});

describe("pago en proceso que se rechaza con otro intento vigente", () => {
  beforeEach(async () => {
    await prisma.pendingBooking.update({
      where: { id: pending.id },
      data: { status: "PROCESSING", paymentId: "1", createdAt: minutesAgo(3 * 24 * 60) },
    });
    fakes.setPayment("1", "rejected", pending);
  });

  test("otro aprobado: crea el turno", async () => {
    approve("2");
    expect((await confirmDepositPayment(pending.id, "1")).outcome).toBe("CONFIRMED");
    expect(await reload(pending)).toMatchObject({ status: "CONFIRMED", paymentId: "2" });
  });

  test("otro en proceso: queda esperando ese", async () => {
    fakes.setPayment("2", "in_process", pending);
    expect((await confirmDepositPayment(pending.id, "1")).outcome).toBe("PROCESSING");
    expect(await reload(pending)).toMatchObject({ status: "PROCESSING", paymentId: "2" });
  });
});

describe("motivo de la revisión", () => {
  test("servicio desactivado: no se informa como horario ocupado", async () => {
    await prisma.service.update({ where: { id: fx.service.id }, data: { active: false } });
    approve("1");
    expect(await confirmDepositPayment(pending.id, "1")).toEqual({ outcome: "NEEDS_REVIEW", slotTaken: false });
    await vi.waitFor(() => expect(fakes.mails.reviewClient).toHaveBeenCalledTimes(1));
    expect(fakes.mails.reviewClient.mock.calls[0][1]).toMatchObject({ slotTaken: false });
  });
});

describe("avisos al cliente", () => {
  test("reserva sin seña: un solo email al cliente", async () => {
    const free = await createBookingFixture({ requiresDeposit: false });
    await createPublicAppointment(free.business.slug, {
      serviceId: free.service.id,
      professionalId: free.professional.id,
      startAt: toLocalISO(free.startAt),
      clientFullName: "Carla Cliente",
      clientPhone: "1133334444",
    });
    await vi.waitFor(() => expect(fakes.mails.owner).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fakes.mails.client).toHaveBeenCalledTimes(1);
  });

  test("turno creado desde la agenda: sigue avisando al cliente", async () => {
    await new AppointmentService().create({
      businessId: fx.business.id,
      professionalId: fx.professional.id,
      clientId: fx.client.id,
      serviceId: fx.service.id,
      startAt: fx.startAt.toISOString(),
    });
    await vi.waitFor(() => expect(fakes.mails.client).toHaveBeenCalledTimes(1));
  });
});
