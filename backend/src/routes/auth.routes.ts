import { Router } from "express";
import {
  registerHandler,
  verifyEmailHandler,
  forgotPasswordHandler,
  resetPasswordHandler,
  loginHandler,
  refreshHandler,
  logoutHandler,
  getBusinessBySlugHandler,
} from "../controllers/auth.controller";
import { validate } from "../middleware/validate";
import { authLimiter, sessionLimiter } from "../middleware/rateLimiter";
import {
  registerBody,
  loginBody,
  forgotPasswordBody,
  resetPasswordBody,
  verifyEmailBody,
  slugParams,
} from "../validators";

const router = Router();

router.get("/business/:slug", sessionLimiter, validate(slugParams, "params"), getBusinessBySlugHandler);
router.post("/register", authLimiter, validate(registerBody), registerHandler);
router.post("/verify-email", authLimiter, validate(verifyEmailBody), verifyEmailHandler);
router.post("/forgot-password", authLimiter, validate(forgotPasswordBody), forgotPasswordHandler);
router.post("/reset-password", authLimiter, validate(resetPasswordBody), resetPasswordHandler);
router.post("/login", authLimiter, validate(loginBody), loginHandler);
router.post("/refresh", sessionLimiter, refreshHandler);
router.post("/logout", sessionLimiter, logoutHandler);

export default router;
