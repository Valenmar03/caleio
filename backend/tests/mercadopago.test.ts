import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "../src/db/prisma";
import { createMPPreference, findMPPaymentId } from "../src/services/mercadopago.service";
import { createPublicAppointment } from "../src/services/public.service";
import { installFakeMP } from "./helpers/fakeMercadoPago";
import { createBookingFixture, toLocalISO } from "./helpers/fixtures";

let mp: ReturnType<typeof installFakeMP>;
beforeEach(() => {
  mp = installFakeMP();
});

const params = {
  accessToken: "TEST-token",
  pendingBookingId: "pb1",
  serviceName: "Corte",
  depositAmount: 500,
  slug: "estetica",
  expiresAt: new Date("2027-01-05T15:00:00Z"),
  timezone: "America/Argentina/Buenos_Aires",
};

const pay = (id: string, status: string, external_reference = "pb1") =>
  mp.payments.set(id, { status, transaction_amount: 500, external_reference });

describe("preferencia de seña", () => {
  test("manda aviso y vencimiento", async () => {
    await createMPPreference(params);
    expect(mp.preferences[0]).toMatchObject({
      notification_url: "https://app.test/api/mercadopago/webhook/pb1",
      auto_return: "approved",
      expires: true,
      expiration_date_to: "2027-01-05T12:00:00.000-03:00",
      external_reference: "pb1",
    });
  });

  test("manda desde cuándo vale el checkout", async () => {
    await createMPPreference(params);
    expect(mp.preferences[0].expiration_date_from).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}-03:00$/);
  });

  test("sin HTTPS no manda notification_url ni auto_return", async () => {
    vi.stubEnv("APP_URL", "http://localhost:5173");
    await createMPPreference(params);
    expect(mp.preferences[0]).not.toHaveProperty("notification_url");
    expect(mp.preferences[0]).not.toHaveProperty("auto_return");
  });

  test("si falla la preferencia, libera el horario", async () => {
    const fx = await createBookingFixture();
    mp.failing = true;
    await expect(
      createPublicAppointment(fx.business.slug, {
        serviceId: fx.service.id,
        professionalId: fx.professional.id,
        startAt: toLocalISO(fx.startAt),
        clientFullName: "Carla Cliente",
        clientPhone: "1133334444",
      })
    ).rejects.toMatchObject({ status: 502 });
    expect(await prisma.pendingBooking.count()).toBe(0);
  });
});

describe("búsqueda del pago de una seña", () => {
  test("prefiere el aprobado, después el que está en proceso", async () => {
    pay("1", "approved");
    pay("2", "in_process");
    pay("3", "rejected");
    expect(await findMPPaymentId("t", "pb1")).toBe("1");
    mp.payments.delete("1");
    expect(await findMPPaymentId("t", "pb1")).toBe("2");
  });

  test("ignora pagos de otra referencia", async () => {
    pay("1", "approved", "otro");
    expect(await findMPPaymentId("t", "pb1")).toBeNull();
  });
});
