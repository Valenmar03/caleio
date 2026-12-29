import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";

/**
 * Ejecuta fn en una transacción que ordena todo lo que ocupa la agenda de un
 * profesional: señas y turnos cargados o movidos a mano. Así, chequear que el
 * horario está libre y escribir el turno no se pueden intercalar.
 */
export function withProfessionalLock<T>(
  professionalId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${professionalId}))`;
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 15_000 }
  );
}
