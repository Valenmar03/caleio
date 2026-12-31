import jwt from "jsonwebtoken";
import request, { type Test } from "supertest";
import { expect, test, vi } from "vitest";
import app from "../src/app";
import { createBookingFixture } from "./helpers/fixtures";

/** Hace el mismo pedido varias veces desde una IP propia del test y devuelve los estados. */
async function repeat(times: number, ip: string, send: () => Test) {
  const statuses: number[] = [];
  for (let i = 0; i < times; i++) statuses.push((await send().set("X-Forwarded-For", ip)).status);
  return statuses;
}

test("30 renovaciones seguidas no se bloquean", async () => {
  const statuses = await repeat(30, "10.1.0.1", () => request(app).post("/auth/refresh"));

  expect(statuses).toEqual(Array(30).fill(401));
});

test("pedir el negocio 30 veces no se bloquea", async () => {
  const fx = await createBookingFixture();

  const statuses = await repeat(30, "10.1.0.2", () => request(app).get(`/auth/business/${fx.business.slug}`));

  expect(statuses).toEqual(Array(30).fill(200));
});

test("el login sigue limitado a 20 intentos", async () => {
  const statuses = await repeat(21, "10.1.0.3", () => request(app).post("/auth/login").send({}));

  expect(statuses.slice(0, 20)).not.toContain(429);
  expect(statuses[20]).toBe(429);
});

test("cambiar la contraseña sigue limitado a 20 intentos", async () => {
  vi.stubEnv("JWT_SECRET", "solo-para-tests");
  const fx = await createBookingFixture();
  const token = jwt.sign({ userId: fx.owner.id, businessId: fx.business.id, role: "OWNER" }, "solo-para-tests");

  const statuses = await repeat(21, "10.1.0.4", () =>
    request(app).post("/auth/change-password").set("Authorization", `Bearer ${token}`).send({})
  );

  expect(statuses.slice(0, 20)).not.toContain(429);
  expect(statuses[20]).toBe(429);
});
