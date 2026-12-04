CREATE TABLE "CustomerNotificationConsentEvent" (
 "id" SERIAL PRIMARY KEY,
 "customerProfileId" INTEGER NOT NULL REFERENCES "CustomerProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
 "purpose" TEXT NOT NULL DEFAULT 'PARCEL_STATUS',
 "phoneE164" TEXT NOT NULL,
 "action" TEXT NOT NULL CHECK ("action" IN ('GRANTED', 'WITHDRAWN', 'PHONE_CHANGED')),
 "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "recordedByUserId" INTEGER,
 "captureMethod" TEXT NOT NULL,
 "noticeVersion" TEXT NOT NULL,
 "noticeText" TEXT NOT NULL,
 "senderName" TEXT NOT NULL
);
CREATE INDEX "customer_notification_consent_lookup_idx"
 ON "CustomerNotificationConsentEvent" ("customerProfileId", "channel", "purpose", "id");
