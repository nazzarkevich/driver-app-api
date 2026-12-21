ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "User" ADD CONSTRAINT "User_email_required_except_customer"
  CHECK ("email" IS NOT NULL OR ("type" = 'Customer' AND NOT "isAdmin" AND NOT "isSuperAdmin"));

CREATE TABLE "CustomerPhoneChallenge" (
  "id" UUID NOT NULL PRIMARY KEY,
  "phone" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "webhookId" TEXT UNIQUE,
  "identityId" TEXT,
  "codeDigest" TEXT,
  "deliveredAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "enrollmentDigest" TEXT UNIQUE,
  "enrollmentUntil" TIMESTAMP(3)
);
CREATE INDEX "CustomerPhoneChallenge_phone_createdAt_idx" ON "CustomerPhoneChallenge" ("phone", "createdAt");
CREATE INDEX "CustomerPhoneChallenge_expiresAt_idx" ON "CustomerPhoneChallenge" ("expiresAt");

CREATE TABLE "CustomerPhoneRateEvent" (
  "id" BIGSERIAL NOT NULL PRIMARY KEY,
  "key" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CustomerPhoneRateEvent_key_createdAt_idx" ON "CustomerPhoneRateEvent" ("key", "createdAt");
CREATE INDEX "CustomerPhoneRateEvent_createdAt_idx" ON "CustomerPhoneRateEvent" ("createdAt");

CREATE TABLE "CustomerPhoneLinkApproval" (
  "customerProfileId" INTEGER NOT NULL PRIMARY KEY REFERENCES "CustomerProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "phone" TEXT NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
