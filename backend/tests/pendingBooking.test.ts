import { beforeEach, describe, expect, test } from "vitest";
import { getActiveHolds } from "../src/services/pendingBooking.service";
import { addMinutes, createBookingFixture, createPending, minutesAgo, type BookingFixture } from "./helpers/fixtures";

let fx: BookingFixture;
beforeEach(async () => {
  fx = await createBookingFixture();
});

const holds = () =>
  getActiveHolds({
    businessId: fx.business.id,
    professionalIds: [fx.professional.id],
    from: fx.startAt,
    to: addMinutes(fx.startAt, 30),
  });

describe("horarios bloqueados por reservas pendientes", () => {
  test("PENDING reciente bloquea", async () => {
    await createPending(fx);
    expect(await holds()).toHaveLength(1);
  });

  test("PENDING de hace 31 min no bloquea", async () => {
    await createPending(fx, { createdAt: minutesAgo(31) });
    expect(await holds()).toHaveLength(0);
  });

  test("PROCESSING de hace 2 días bloquea", async () => {
    await createPending(fx, { createdAt: minutesAgo(2880), status: "PROCESSING" });
    expect(await holds()).toHaveLength(1);
  });

  test.each(["CONFIRMED", "NEEDS_REVIEW"] as const)("%s no bloquea", async (status) => {
    await createPending(fx, { status });
    expect(await holds()).toHaveLength(0);
  });

  test("una reserva que termina antes no bloquea", async () => {
    await createPending(fx, { startAt: addMinutes(fx.startAt, -30) });
    expect(await holds()).toHaveLength(0);
  });

  test("endAt usa la duración del servicio reservado", async () => {
    await createPending(fx);
    expect((await holds())[0].endAt).toEqual(addMinutes(fx.startAt, 30));
  });
});
