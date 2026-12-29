import { Router } from "express";
import { mercadoPagoWebhookHandler } from "../controllers/mercadopago.controller";

const router = Router();

// Público: lo llama MercadoPago.
router.post("/webhook/:pendingBookingId", mercadoPagoWebhookHandler);

export default router;
