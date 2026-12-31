import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import path from "path";
import { prisma } from "./db/prisma";
import authRoutes from "./routes/auth.routes";
import publicRoutes from "./routes/public.routes";
import mercadopagoRoutes from "./routes/mercadopago.routes";
import routes from "./routes";
import { publicLimiter, apiLimiter, webhookLimiter } from "./middleware/rateLimiter";
import { webhookHandler } from "./controllers/billing.controller";

const app = express();

app.set("trust proxy", 1);

const allowedOrigin = process.env.ALLOWED_ORIGIN ?? "http://localhost:5173";
app.use(cors({ origin: allowedOrigin, credentials: true }));

// Webhook must use raw body — registered BEFORE express.json()
app.post("/billing/webhook", express.raw({ type: "application/json" }), webhookHandler);

app.use(express.json());
app.use(cookieParser());
// Los archivos subidos por usuarios se sirven con headers que impiden que el
// navegador los ejecute como documento (SVG/HTML) en el origen de la API.
app.use(
  "/uploads",
  express.static(path.join(__dirname, "..", "public", "uploads"), {
    setHeaders: (res) => {
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
    },
  })
);

app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "lumina-api" });
});

app.get("/health/db", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, db: "connected" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, db: "error" });
  }
});

app.use("/auth", authRoutes); // cada ruta tiene su límite
app.use("/booking", publicLimiter, publicRoutes);
app.use("/mercadopago", webhookLimiter, mercadopagoRoutes);
app.use(apiLimiter, routes);

export default app;
