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

export const occupySlot = (fx: BookingFixture) =>
  prisma.appointment.create({
    data: {
      businessId: fx.business.id,
      professionalId: fx.professional.id,
      clientId: fx.client.id,
      serviceId: fx.service.id,
      startAt: fx.startAt,
      endAt: addMinutes(fx.startAt, 30),
    },
  });
