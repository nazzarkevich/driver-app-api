-- CreateEnum
CREATE TYPE "JourneyDeliveryListKind" AS ENUM ('Custom', 'NovaPost');

-- AlterTable
ALTER TABLE "Parcel" ADD COLUMN     "deliveryListId" INTEGER,
ADD COLUMN     "deliveryListMembershipVersion" UUID NOT NULL DEFAULT gen_random_uuid();

-- AlterTable
ALTER TABLE "Journey" ADD COLUMN     "deliveryListsInitializedAt" TIMESTAMP(3),
ADD COLUMN     "deliveryListsRevision" UUID NOT NULL DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "JourneyDeliveryList" (
    "id" SERIAL NOT NULL,
    "journeyId" INTEGER NOT NULL,
    "businessId" INTEGER NOT NULL,
    "kind" "JourneyDeliveryListKind" NOT NULL DEFAULT 'Custom',
    "name" VARCHAR(120) NOT NULL,
    "responsibleUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JourneyDeliveryList_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_list_order_idx" ON "JourneyDeliveryList"("businessId", "journeyId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyDeliveryList_id_journeyId_businessId_key" ON "JourneyDeliveryList"("id", "journeyId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "User_id_businessId_key" ON "User"("id", "businessId");

-- CreateIndex
CREATE INDEX "parcel_delivery_list_idx" ON "Parcel"("businessId", "journeyId", "deliveryListId", "isDeleted", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Journey_id_businessId_key" ON "Journey"("id", "businessId");

-- AddForeignKey
ALTER TABLE "Parcel" ADD CONSTRAINT "Parcel_deliveryListId_journeyId_businessId_fkey" FOREIGN KEY ("deliveryListId", "journeyId", "businessId") REFERENCES "JourneyDeliveryList"("id", "journeyId", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "JourneyDeliveryList" ADD CONSTRAINT "JourneyDeliveryList_journeyId_businessId_fkey" FOREIGN KEY ("journeyId", "businessId") REFERENCES "Journey"("id", "businessId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "JourneyDeliveryList" ADD CONSTRAINT "JourneyDeliveryList_responsibleUserId_businessId_fkey" FOREIGN KEY ("responsibleUserId", "businessId") REFERENCES "User"("id", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "Parcel" ADD CONSTRAINT "parcel_delivery_requires_journey"
  CHECK ("deliveryListId" IS NULL OR "journeyId" IS NOT NULL);
ALTER TABLE "JourneyDeliveryList" ADD CONSTRAINT "delivery_list_name_nonempty"
  CHECK (length(btrim(name)) > 0);
CREATE UNIQUE INDEX "journey_nova_post_list_unique"
  ON "JourneyDeliveryList" ("journeyId") WHERE kind = 'NovaPost';

CREATE FUNCTION delivery_ensure_system_list(journey_id integer) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "JourneyDeliveryList" ("journeyId", "businessId", kind, name, "updatedAt")
  SELECT j.id, j."businessId", 'NovaPost', 'Нова Пошта', now()
  FROM "Journey" j JOIN "Country" origin ON origin.id = j."startCountryId"
    JOIN "Country" destination ON destination.id = j."endCountryId"
  WHERE j.id = journey_id AND NOT j."isDeleted"
    AND upper(origin."isoCode") IN ('GB', 'UK') AND upper(destination."isoCode") = 'UA'
  ON CONFLICT ("journeyId") WHERE kind = 'NovaPost' DO NOTHING;
END;
$$;

CREATE FUNCTION delivery_journey_route() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM delivery_ensure_system_list(NEW.id);
  UPDATE "Journey" SET "deliveryListsInitializedAt" = coalesce("deliveryListsInitializedAt", now())
  WHERE id = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_journey_route AFTER INSERT OR UPDATE OF "startCountryId", "endCountryId"
  ON "Journey" FOR EACH ROW EXECUTE FUNCTION delivery_journey_route();

CREATE FUNCTION delivery_list_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'NovaPost' AND
    ((TG_OP = 'DELETE' AND pg_trigger_depth() = 1) OR
     (TG_OP = 'UPDATE' AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.kind IS DISTINCT FROM OLD.kind))) THEN
    RAISE EXCEPTION 'System delivery list is permanent' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW."journeyId" IS DISTINCT FROM OLD."journeyId" OR NEW."businessId" IS DISTINCT FROM OLD."businessId" THEN
    RAISE EXCEPTION 'Delivery lists cannot change journeys' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_list_guard BEFORE UPDATE OR DELETE ON "JourneyDeliveryList"
  FOR EACH ROW EXECUTE FUNCTION delivery_list_guard();

CREATE FUNCTION delivery_list_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE journey_id integer;
BEGIN
  IF TG_OP = 'DELETE' THEN journey_id := OLD."journeyId"; ELSE journey_id := NEW."journeyId"; END IF;
  UPDATE "Journey" SET "deliveryListsRevision" = gen_random_uuid(), "updatedAt" = now() WHERE id = journey_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER delivery_list_revision AFTER INSERT OR UPDATE OR DELETE ON "JourneyDeliveryList"
  FOR EACH ROW EXECUTE FUNCTION delivery_list_revision();

CREATE FUNCTION delivery_parcel_membership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE initialize boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN initialize := true;
  ELSE initialize := NEW."journeyId" IS DISTINCT FROM OLD."journeyId" OR (OLD."isDeleted" AND NOT NEW."isDeleted"); END IF;
  IF NEW."journeyId" IS NULL OR NEW."isDeleted" THEN NEW."deliveryListId" := NULL;
  ELSIF initialize THEN
    PERFORM delivery_ensure_system_list(NEW."journeyId");
    NEW."deliveryListId" := NULL;
    IF NEW."destinationType" = 'NovaPostWarehouse' THEN
      SELECT l.id INTO NEW."deliveryListId" FROM "JourneyDeliveryList" l
      JOIN "Journey" j ON j.id = l."journeyId"
      JOIN "Country" origin ON origin.id = j."startCountryId"
      JOIN "Country" destination ON destination.id = j."endCountryId"
      WHERE l."journeyId" = NEW."journeyId" AND l."businessId" = NEW."businessId" AND l.kind = 'NovaPost'
        AND upper(origin."isoCode") IN ('GB', 'UK') AND upper(destination."isoCode") = 'UA';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN NEW."deliveryListMembershipVersion" := gen_random_uuid();
  ELSIF NEW."journeyId" IS DISTINCT FROM OLD."journeyId" OR NEW."deliveryListId" IS DISTINCT FROM OLD."deliveryListId"
    OR NEW."isDeleted" IS DISTINCT FROM OLD."isDeleted" THEN
    NEW."deliveryListMembershipVersion" := gen_random_uuid();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_parcel_membership BEFORE INSERT OR UPDATE OF "journeyId", "deliveryListId", "isDeleted"
  ON "Parcel" FOR EACH ROW EXECUTE FUNCTION delivery_parcel_membership();

CREATE FUNCTION delivery_parcel_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_journey integer; new_journey integer; changed boolean := true;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_journey := OLD."journeyId"; END IF;
  IF TG_OP <> 'DELETE' THEN new_journey := NEW."journeyId"; END IF;
  IF TG_OP = 'UPDATE' THEN
    changed := NEW."deliveryListMembershipVersion" IS DISTINCT FROM OLD."deliveryListMembershipVersion";
  END IF;
  IF changed THEN
    PERFORM id FROM "Journey" WHERE id IN (old_journey, new_journey) ORDER BY id FOR UPDATE;
    UPDATE "Journey" SET "deliveryListsRevision" = gen_random_uuid(), "updatedAt" = now()
    WHERE id IN (old_journey, new_journey);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER delivery_parcel_revision AFTER INSERT OR UPDATE OF "journeyId", "deliveryListId", "isDeleted" OR DELETE
  ON "Parcel" FOR EACH ROW EXECUTE FUNCTION delivery_parcel_revision();

DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT id FROM "Journey" WHERE NOT "isDeleted" AND "deliveryListsInitializedAt" IS NULL ORDER BY id LOOP
    PERFORM delivery_ensure_system_list(item.id);
    UPDATE "Parcel" p SET "deliveryListId" = l.id
      FROM "JourneyDeliveryList" l
      WHERE p."journeyId" = item.id AND NOT p."isDeleted" AND p."destinationType" = 'NovaPostWarehouse'
        AND l."journeyId" = item.id AND l."businessId" = p."businessId" AND l.kind = 'NovaPost'
        AND p."deliveryListId" IS NULL;
    UPDATE "Journey" SET "deliveryListsInitializedAt" = now() WHERE id = item.id;
  END LOOP;
END;
$$;
