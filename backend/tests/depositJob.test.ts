import type { PendingBooking } from "@prisma/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "../src/db/prisma";
import { runDepositJob } from "../src/jobs/deposit.job";
import { confirmDepositPayment } from "../src/services/deposit.service";
import { listUnbookedDeposits } from "../src/scripts/listar-senas-sin-turno";
import { installDepositFakes, occupySlot, reload } from "./helpers/deposits";
import { addMinutes, createBookingFixture, createPending, minutesAgo, type BookingFixture } from "./helpers/fixtures";

let fx: BookingFixture;
let pending: PendingBooking;
let fakes: ReturnType<typeof installDepositFakes>;

beforeEach(async () => {
  fakes = installDepositFakes();
  fx = await createBookingFixture();
  pending = await createPending(fx);
});

const appointments = () => prisma.appointment.count();
const setCreatedAt = (createdAt: Date, status: "PENDING" | "PROCESSING" = "PENDING") =>
  prisma.pendingBooking.update({ where: { id: pending.id }, data: { createdAt, status } });

describe("proceso que recupera señas sin aviso", () => {
  test("recupera un pago aprobado", async () => {
    fakes.setPayment("1", "approved", pending);
    await runDepositJob();
    expect(await appointments()).toBe(1);
  });

  test("sin pago, no toca la reserva", async () => {
    await runDepositJob();
    expect((await reload(pending)).status).toBe("PENDING");
  });

  test("no revisa PENDING de más de 24 horas", async () => {
    await setCreatedAt(minutesAgo(25 * 60));
    fakes.setPayment("1", "approved", pending);
    await runDepositJob();
    expect(await appointments()).toBe(0);
  });

  test("revisa PROCESSING sin importar la edad", async () => {
    await setCreatedAt(minutesAgo(3 * 24 * 60), "PROCESSING");
    fakes.setPayment("1", "approved", pending);
    await runDepositJob();
    expect(await appointments()).toBe(1);
  });

  test("libera un pago en proceso que se rechazó, aunque haya un intento posterior", async () => {
    await setCreatedAt(minutesAgo(60), "PROCESSING");
    await prisma.pendingBooking.update({ where: { id: pending.id }, data: { paymentId: "1" } });
    fakes.setPayment("1", "rejected", pending);
    fakes.setPayment("2", "rejected", pending);
    await runDepositJob();
    expect(await reload(pending)).toMatchObject({ status: "PENDING", paymentId: null });
  });

  test.each([
    ["quitó", null],
    ["cambió por uno inválido", "BROKEN-token"],
  ])("pago en proceso y el negocio %s el token: al llegar la hora pasa a revisión", async (_name, mpAccessToken) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.business.update({ where: { id: fx.business.id }, data: { mpAccessToken } });
    await prisma.pendingBooking.update({
      where: { id: pending.id },
      data: { status: "PROCESSING", paymentId: "1" },
    });

    await runDepositJob();
    expect((await reload(pending)).status).toBe("PROCESSING");

    await runDepositJob(addMinutes(fx.startAt, 1));
    expect(await reload(pending)).toMatchObject({ status: "NEEDS_REVIEW", reviewReason: "UNVERIFIED" });
    expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(1);
    expect(fakes.mails.reviewOwner.mock.calls[0][1]).toMatchObject({ reason: "UNVERIFIED" });
    expect(fakes.mails.reviewClient).not.toHaveBeenCalled();
  });

  test("un error en una reserva no frena las demás", async () => {
    const broken = await createBookingFixture();
    await prisma.business.update({ where: { id: broken.business.id }, data: { mpAccessToken: "BROKEN-token" } });
    await createPending(broken, { createdAt: minutesAgo(10) });
    fakes.setPayment("1", "approved", pending);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await runDepositJob();
    expect(await appointments()).toBe(1);
    expect(log).toHaveBeenCalled();
  });

  test("reintenta el email de revisión que falló", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakes.mails.reviewOwner.mockRejectedValueOnce(new Error("resend"));
    await occupySlot(fx);
    fakes.setPayment("1", "approved", pending);
    await confirmDepositPayment(pending.id, "1");
    await vi.waitFor(() => expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect((await reload(pending)).ownerNotifiedAt).toBeNull());

    await runDepositJob();
    expect(fakes.mails.reviewOwner).toHaveBeenCalledTimes(2);
    expect((await reload(pending)).ownerNotifiedAt).not.toBeNull();
    expect(fakes.mails.reviewClient).toHaveBeenCalledTimes(1);
  });
});

describe("lista de señas viejas sin turno", () => {
  test("muestra las pagadas de más de 24 horas sin escribir en la base", async () => {
    await setCreatedAt(minutesAgo(25 * 60));
    await createPending(fx, { createdAt: minutesAgo(26 * 60) }); // abandonada, sin pago
    fakes.setPayment("1", "approved", pending);
    const before = await prisma.pendingBooking.findMany({ orderBy: { id: "asc" } });

    const rows = await listUnbookedDeposits();

    expect(rows).toEqual([
      expect.objectContaining({ business: "Estética Test", client: "Carla Cliente", phone: "1133334444", amount: 500, paymentId: "1" }),
    ]);
    expect(await prisma.pendingBooking.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(await appointments()).toBe(0);
    expect(fakes.mails.client).not.toHaveBeenCalled();
  });
});
