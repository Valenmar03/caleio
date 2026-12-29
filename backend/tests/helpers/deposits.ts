import type { PendingBooking } from "@prisma/client";
import { vi } from "vitest";
import { prisma } from "../../src/db/prisma";
import * as email from "../../src/services/email.service";
import { installFakeMP } from "./fakeMercadoPago";
import { addMinutes, type BookingFixture } from "./fixtures";

/** MercadoPago simulado y emails espiados para los tests de señas. */
export function installDepositFakes() {
  const mp = installFakeMP();
  const mails = {
    client: vi.spyOn(email, "sendAppointmentConfirmed").mockResolvedValue(),
    owner: vi.spyOn(email, "sendNewAppointmentOwner").mockResolvedValue(),
    reviewOwner: vi.spyOn(email, "sendDepositReviewOwner").mockResolvedValue(),
    reviewClient: vi.spyOn(email, "sendDepositReviewClient").mockResolvedValue(),
  };
  const setPayment = (id: string, status: string, pending: PendingBooking) =>
    mp.payments.set(id, { status, transaction_amount: 500, external_reference: pending.id });

  return { mp, mails, setPayment };
}

export const reload = (pending: PendingBooking) =>
  prisma.pendingBooking.findUniqueOrThrow({ where: { id: pending.id } });

/** Ocupa el horario de la reserva: por defecto, con el turno de otra persona. */
export async function occupySlot(fx: BookingFixture, opts: { sameClient?: boolean; depositAmount?: number } = {}) {
  const client = opts.sameClient
    ? fx.client
    : await prisma.client.create({
        data: { businessId: fx.business.id, fullName: "Otra Persona", phone: "1100000000" },
      });
  return prisma.appointment.create({
    data: {
      businessId: fx.business.id,
      professionalId: fx.professional.id,
      clientId: client.id,
      serviceId: fx.service.id,
      startAt: fx.startAt,
      endAt: addMinutes(fx.startAt, 30),
      depositAmount: opts.depositAmount ?? 0,
    },
  });
}
