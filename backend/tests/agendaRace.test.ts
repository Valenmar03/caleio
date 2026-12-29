// Archivo aparte a propósito: estas carreras dejan avisos saliendo sin que nadie
// los espere, y no tienen que caer en los espías de otros tests.
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "../src/db/prisma";
import { AppointmentService } from "../src/services/appointments.service";
import { confirmDepositPayment } from "../src/services/deposit.service";
import { installDepositFakes } from "./helpers/deposits";
import { createBookingFixture, createPending, type BookingFixture } from "./helpers/fixtures";

let fx: BookingFixture;
let fakes: ReturnType<typeof installDepositFakes>;

beforeEach(async () => {
  fakes = installDepositFakes();
  fx = await createBookingFixture();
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
      fakes.setPayment(`${100 + i}`, "approved", p);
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
      fakes.setPayment(`${100 + i}`, "approved", p);
      const move =
        method === "update"
          ? service.update({ ...input(other.id, slot(i)), appointmentId: appointment.id })
          : service.reschedule({ businessId: fx.business.id, appointmentId: appointment.id, startAt: slot(i).toISOString() });
      await Promise.allSettled([confirmDepositPayment(p.id, `${100 + i}`), move]);
    }
    expect(await overlaps()).toBe(0);
  });
});
