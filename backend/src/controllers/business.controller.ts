import { Request, Response } from "express";
import { businessService, getBusinessUnavailabilities, createBusinessUnavailability, deleteBusinessUnavailability } from "../services/business.service";

export async function getBusinessHandler(req: Request, res: Response) {
  try {
    const { businessId } = req.user!;
    const business = await businessService.getBusiness(businessId);
    return res.json({ business });
  } catch (err: any) {
    return res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
  }
}

export async function updateBusinessHandler(req: Request, res: Response) {
  try {
    const { businessId } = req.user!;
    const { name, slug, timezone, mpAccessToken, waPhoneNumberId, waAccessToken, waReminderHours, emailNotificationsEnabled, emailReminderHours, onboardingCompleted, address, whatsappPhone, bookingTheme, tagline } = req.body;
    const business = await businessService.updateBusiness(businessId, { name, slug, timezone, mpAccessToken, waPhoneNumberId, waAccessToken, waReminderHours, emailNotificationsEnabled, emailReminderHours, onboardingCompleted, address, whatsappPhone, bookingTheme, tagline });
    return res.json({ business });
  } catch (err: any) {
    return res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
  }
}

export async function getBusinessUnavailabilitiesHandler(req: Request, res: Response) {
  try {
    const { businessId } = req.user!;
    const unavailabilities = await getBusinessUnavailabilities(businessId);
    return res.json({ unavailabilities });
  } catch (err: any) {
    return res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
  }
}

export async function createBusinessUnavailabilityHandler(req: Request, res: Response) {
  try {
    const { businessId } = req.user!;
    const { date, reason, cancelConflicting, conflictIds } = req.body;
    const unavailability = await createBusinessUnavailability(businessId, { date, reason, cancelConflicting, conflictIds });
    return res.status(201).json({ unavailability });
  } catch (err: any) {
    if (err?.status === 409 && err?.conflicts) {
      return res.status(409).json({ error: "CONFLICTING_APPOINTMENTS", conflicts: err.conflicts });
    }
    return res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
  }
}

export async function deleteBusinessUnavailabilityHandler(req: Request, res: Response) {
  try {
    const { businessId } = req.user!;
    const unavailabilityId = req.params.unavailabilityId as string;
    await deleteBusinessUnavailability(businessId, unavailabilityId);
    return res.status(204).send();
  } catch (err: any) {
    return res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
  }
}
