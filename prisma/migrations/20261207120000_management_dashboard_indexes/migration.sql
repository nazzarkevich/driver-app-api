CREATE INDEX "customer_dashboard_created_idx" ON "CustomerProfile" ("businessId", "isDeleted", "createdAt");
CREATE INDEX "journey_dashboard_status_idx" ON "Journey" ("businessId", "isDeleted", "status", "departureDate", "id");
CREATE INDEX "parcel_dashboard_pickup_idx" ON "Parcel" ("businessId", "journeyId", "isDeleted", "pickedUpAt", "pickedUpByDriverId");
