import { expect, test } from "vitest";
import { createMPPreference } from "../src/services/mercadopago.service";
import { installFakeMP } from "./helpers/fakeMercadoPago";

test("no ofrece pago en efectivo para las señas", async () => {
  const mp = installFakeMP();
  await createMPPreference({
    accessToken: "TEST-token",
    pendingBookingId: "pb1",
    serviceName: "Corte",
    depositAmount: 500,
    slug: "estetica",
    expiresAt: new Date(),
    timezone: "America/Argentina/Buenos_Aires",
  });
  expect(mp.preferences[0].payment_methods.excluded_payment_types).toEqual([{ id: "ticket" }, { id: "atm" }]);
});
