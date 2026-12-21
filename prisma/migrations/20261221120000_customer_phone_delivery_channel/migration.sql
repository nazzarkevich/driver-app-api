ALTER TABLE "CustomerPhoneChallenge" ADD COLUMN "preludeRequestId" TEXT;

CREATE TABLE "CustomerPhoneDeliveryAttempt" (
  "requestId" TEXT NOT NULL PRIMARY KEY,
  "channel" TEXT NOT NULL,
  "attemptedAt" TIMESTAMP(3) NOT NULL
);

CREATE INDEX "CustomerPhoneDeliveryAttempt_attemptedAt_idx"
  ON "CustomerPhoneDeliveryAttempt" ("attemptedAt");
