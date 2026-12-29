import { afterEach, beforeEach, vi } from "vitest";

// Antes de cualquier import de la app. Los valores vacíos son a propósito:
// Prisma carga el .env y no pisa lo que ya está definido.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.RESEND_API_KEY = "";
process.env.APP_URL = "https://app.test";

beforeEach(async () => {
  const { prisma } = await import("../src/db/prisma");
  // Appointment va antes por el Restrict de Service; el resto cae en cascada.
  await prisma.pendingBooking.deleteMany();
  await prisma.appointment.deleteMany();
  await prisma.business.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
