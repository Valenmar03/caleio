CREATE TYPE "PendingBookingStatus" AS ENUM ('PENDING', 'PROCESSING', 'CONFIRMED', 'NEEDS_REVIEW');

ALTER TABLE "PendingBooking"
  ADD COLUMN "status" "PendingBookingStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "paymentId" TEXT,
  ADD COLUMN "appointmentId" TEXT,
  ADD COLUMN "reviewReason" TEXT,
  ADD COLUMN "ownerNotifiedAt" TIMESTAMP(3);

CREATE INDEX "PendingBooking_status_createdAt_idx" ON "PendingBooking"("status", "createdAt");
