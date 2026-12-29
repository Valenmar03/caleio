import type { PendingBooking } from "@prisma/client";
import request from "supertest";
import { beforeEach, expect, test } from "vitest";
import app from "../src/app";
import { prisma } from "../src/db/prisma";
import { installDepositFakes, reload } from "./helpers/deposits";
import { createBookingFixture, createPending, type BookingFixture } from "./helpers/fixtures";

let fx: BookingFixture;
let pending: PendingBooking;
let fakes: ReturnType<typeof installDepositFakes>;

beforeEach(async () => {
  fakes = installDepositFakes();
  fx = await createBookingFixture();
  pending = await createPending(fx);
  fakes.setPayment("1", "approved", pending);
});

const url = (id: string) => `/mercadopago/webhook/${id}`;
const appointments = () => prisma.appointment.count();

test("un aviso aprobado crea el turno sin que vuelva el navegador", async () => {
  const res = await request(app)
    .post(`${url(pending.id)}?data.id=1&type=payment`)
    .send({ type: "payment", data: { id: "1" } });
  expect(res.status).toBe(200);
  expect(await appointments()).toBe(1);
});

test("aviso solo por body", async () => {
  const res = await request(app).post(url(pending.id)).send({ type: "payment", data: { id: "1" } });
  expect(res.status).toBe(200);
  expect(await appointments()).toBe(1);
});

test("formato viejo", async () => {
  const res = await request(app).post(`${url(pending.id)}?topic=payment&id=1`);
  expect(res.status).toBe(200);
  expect(await appointments()).toBe(1);
});

test("otro tipo de aviso: 200 y nada más", async () => {
  const res = await request(app).post(`${url(pending.id)}?topic=merchant_order&id=1`);
  expect(res.status).toBe(200);
  expect(await appointments()).toBe(0);
});

test("un ID que no es numérico se ignora", async () => {
  const res = await request(app).post(`${url(pending.id)}?type=payment&data.id=../1`);
  expect(res.status).toBe(200);
  expect(await appointments()).toBe(0);
});

test("reserva inexistente: 200, no tiene sentido que reintente", async () => {
  const res = await request(app).post(`${url("no-existe")}?type=payment&data.id=1`);
  expect(res.status).toBe(200);
});

test("MercadoPago caído: 500 y la reserva no cambia", async () => {
  fakes.mp.failing = true;
  const res = await request(app).post(`${url(pending.id)}?type=payment&data.id=1`);
  expect(res.status).toBe(500);
  expect((await reload(pending)).status).toBe("PENDING");
});
