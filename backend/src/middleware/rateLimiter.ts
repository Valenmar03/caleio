import rateLimit from "express-rate-limit";

// Rutas de auth sensibles: login, register, forgot-password, reset-password, verify-email
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Intentá de nuevo en 15 minutos." },
});

// Renovar y cerrar sesión o pedir el nombre del negocio pasa solo al usar la app:
// no gasta intentos de login.
export const sessionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiadas solicitudes. Intentá de nuevo en un momento." },
});

// Rutas públicas de reserva (sin auth)
export const publicLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiadas solicitudes. Intentá de nuevo en un momento." },
});

// API interna (usuarios autenticados)
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiadas solicitudes. Intentá de nuevo en un momento." },
});

// Avisos de MercadoPago: todos llegan desde sus servidores, con su propio cupo.
export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiadas solicitudes. Intentá de nuevo en un momento." },
});
