import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { join } from 'path';

const migration = readFileSync(
  join(
    __dirname,
    '../prisma/migrations/20261210120000_journey_delivery_lists/migration.sql',
  ),
  'utf8',
);
const baseline = `
CREATE TYPE "ParcelDestinationType" AS ENUM ('CustomerAddress', 'NovaPostWarehouse');
CREATE TABLE "Country" (id integer PRIMARY KEY, "isoCode" text);
CREATE TABLE "User" (id integer PRIMARY KEY, "businessId" integer NOT NULL);
CREATE TABLE "Journey" (id integer PRIMARY KEY, "businessId" integer NOT NULL, "startCountryId" integer REFERENCES "Country", "endCountryId" integer REFERENCES "Country", "isDeleted" boolean NOT NULL DEFAULT false, "updatedAt" timestamp NOT NULL DEFAULT now());
CREATE TABLE "Parcel" (id integer PRIMARY KEY, "businessId" integer NOT NULL, "journeyId" integer REFERENCES "Journey", "destinationType" "ParcelDestinationType" NOT NULL, "isDeleted" boolean NOT NULL DEFAULT false);
INSERT INTO "Country" VALUES (1,'GB'), (2,'UA'), (3,'FR');
INSERT INTO "User" VALUES (7,3),(8,4);
INSERT INTO "Journey" (id,"businessId","startCountryId","endCountryId") VALUES (11,3,1,2),(12,3,1,2),(13,4,1,2),(14,3,2,1);
INSERT INTO "Parcel" VALUES (101,3,11,'NovaPostWarehouse',false),(102,3,11,'CustomerAddress',false),(103,3,14,'NovaPostWarehouse',false);
`;
let db: PGlite;
async function parcel(id = 101) {
  return (await db.query<any>('SELECT * FROM "Parcel" WHERE id=$1', [id]))
    .rows[0];
}
async function system(journey = 11) {
  return (
    await db.query<any>(
      'SELECT * FROM "JourneyDeliveryList" WHERE "journeyId"=$1 AND kind=\'NovaPost\'',
      [journey],
    )
  ).rows[0];
}
beforeEach(async () => {
  db = new PGlite();
  await db.exec(baseline);
  await db.exec(migration);
}, 30000);
afterEach(async () => {
  await db.close();
});

describe('PostgreSQL delivery list lifecycle', () => {
  it('backfills existing journeys, uniquely creates mandatory lists and leaves non-Nova parcels unassigned', async () => {
    expect((await parcel()).deliveryListId).toBe((await system()).id);
    expect((await parcel(102)).deliveryListId).toBeNull();
    expect((await parcel(103)).deliveryListId).toBeNull();
    expect(await system(14)).toBeUndefined();
    await db.exec(
      'SELECT delivery_ensure_system_list(11); SELECT delivery_ensure_system_list(11)',
    );
    expect(
      (
        await db.query<any>(
          'SELECT count(*) FROM "JourneyDeliveryList" WHERE "journeyId"=11',
        )
      ).rows[0].count,
    ).toBe(1);
  });
  it('preserves manual removal and rerunnable initialization without reassigning on same-journey or destination updates', async () => {
    const before = await parcel();
    await db.exec('UPDATE "Parcel" SET "deliveryListId"=NULL WHERE id=101');
    const removed = await parcel();
    expect(removed.deliveryListMembershipVersion).not.toBe(
      before.deliveryListMembershipVersion,
    );
    await db.exec(
      'UPDATE "Parcel" SET "journeyId"="journeyId" WHERE id=101; UPDATE "Parcel" SET "destinationType"=\'NovaPostWarehouse\' WHERE id=101;',
    );
    const backfill = migration.slice(migration.lastIndexOf('DO $$'));
    await db.exec(backfill);
    expect((await parcel()).deliveryListId).toBeNull();
    expect((await parcel()).deliveryListMembershipVersion).toBe(
      removed.deliveryListMembershipVersion,
    );
  });
  it('initializes new attached parcels, moves between journeys and clears membership on cancellation', async () => {
    await db.exec(
      'INSERT INTO "Parcel" (id,"businessId","journeyId","destinationType") VALUES (104,3,11,\'NovaPostWarehouse\')',
    );
    expect((await parcel(104)).deliveryListId).toBe((await system()).id);
    await db.exec('UPDATE "Parcel" SET "journeyId"=12 WHERE id=104');
    expect((await parcel(104)).deliveryListId).toBe((await system(12)).id);
    const moved = await parcel(104);
    await db.exec('UPDATE "Parcel" SET "journeyId"=NULL WHERE id=104');
    expect((await parcel(104)).deliveryListId).toBeNull();
    expect((await parcel(104)).deliveryListMembershipVersion).not.toBe(
      moved.deliveryListMembershipVersion,
    );
  });
  it('creates a system list on route change without redistributing manually organized parcels', async () => {
    await db.exec(
      'UPDATE "Journey" SET "startCountryId"=1,"endCountryId"=2 WHERE id=14',
    );
    expect(await system(14)).toBeDefined();
    expect((await parcel(103)).deliveryListId).toBeNull();
    await db.exec(
      'UPDATE "Journey" SET "startCountryId"=2,"endCountryId"=1 WHERE id=14',
    );
    expect(await system(14)).toBeDefined();
    await db.exec(
      'INSERT INTO "Parcel" (id,"businessId","journeyId","destinationType") VALUES (104,3,14,\'NovaPostWarehouse\')',
    );
    expect((await parcel(104)).deliveryListId).toBeNull();
  });
  it('enforces company/journey membership and responsible-user foreign keys', async () => {
    const otherJourney = await system(12);
    const otherCompany = await system(13);
    await expect(
      db.query('UPDATE "Parcel" SET "deliveryListId"=$1 WHERE id=101', [
        otherJourney.id,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query('UPDATE "Parcel" SET "deliveryListId"=$1 WHERE id=101', [
        otherCompany.id,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query(
        'UPDATE "JourneyDeliveryList" SET "responsibleUserId"=8 WHERE id=$1',
        [(await system()).id],
      ),
    ).rejects.toThrow();
    await db.query(
      'UPDATE "JourneyDeliveryList" SET "responsibleUserId"=7 WHERE id=$1',
      [(await system()).id],
    );
  });
  it('protects system lists and allows cascading deletion of an empty journey', async () => {
    await expect(
      db.query('DELETE FROM "JourneyDeliveryList" WHERE id=$1', [
        (await system()).id,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query('UPDATE "JourneyDeliveryList" SET name=\'Other\' WHERE id=$1', [
        (await system()).id,
      ]),
    ).rejects.toThrow();
    await db.exec('DELETE FROM "Journey" WHERE id=12');
    expect(await system(12)).toBeUndefined();
  });
  it('deletes custom lists only after unassignment and retains the parcel in its journey', async () => {
    const custom = (
      await db.query<any>(
        'INSERT INTO "JourneyDeliveryList" ("journeyId","businessId",name,"updatedAt") VALUES (11,3,\'Львів\',now()) RETURNING id',
      )
    ).rows[0];
    await db.query('UPDATE "Parcel" SET "deliveryListId"=$1 WHERE id=101', [
      custom.id,
    ]);
    await expect(
      db.query('DELETE FROM "JourneyDeliveryList" WHERE id=$1', [custom.id]),
    ).rejects.toThrow();
    await db.transaction(async (tx) => {
      await tx.query(
        'UPDATE "Parcel" SET "deliveryListId"=NULL WHERE "deliveryListId"=$1',
        [custom.id],
      );
      await tx.query('DELETE FROM "JourneyDeliveryList" WHERE id=$1', [
        custom.id,
      ]);
    });
    expect((await parcel()).journeyId).toBe(11);
    expect((await parcel()).deliveryListId).toBeNull();
  });
  it('rotates revisions on deletion and membership changes and prevents ABA version reuse', async () => {
    const original = await parcel();
    const revision = (
      await db.query<any>(
        'SELECT "deliveryListsRevision" FROM "Journey" WHERE id=11',
      )
    ).rows[0].deliveryListsRevision;
    await db.exec('UPDATE "Parcel" SET "deliveryListId"=NULL WHERE id=101');
    await db.query('UPDATE "Parcel" SET "deliveryListId"=$1 WHERE id=101', [
      original.deliveryListId,
    ]);
    expect((await parcel()).deliveryListMembershipVersion).not.toBe(
      original.deliveryListMembershipVersion,
    );
    await db.exec('DELETE FROM "Parcel" WHERE id=102');
    expect(
      (
        await db.query<any>(
          'SELECT "deliveryListsRevision" FROM "Journey" WHERE id=11',
        )
      ).rows[0].deliveryListsRevision,
    ).not.toBe(revision);
  });
  it('rolls back membership and revision changes when a later batch write fails', async () => {
    const before = await parcel();
    const revision = (
      await db.query<any>(
        'SELECT "deliveryListsRevision" FROM "Journey" WHERE id=11',
      )
    ).rows[0].deliveryListsRevision;
    const foreign = await system(13);
    await expect(
      db.transaction(async (tx) => {
        await tx.query(
          'UPDATE "Parcel" SET "deliveryListId"=NULL WHERE id=101',
        );
        await tx.query('UPDATE "Parcel" SET "deliveryListId"=$1 WHERE id=102', [
          foreign.id,
        ]);
      }),
    ).rejects.toThrow();
    expect(await parcel()).toEqual(before);
    expect(
      (
        await db.query<any>(
          'SELECT "deliveryListsRevision" FROM "Journey" WHERE id=11',
        )
      ).rows[0].deliveryListsRevision,
    ).toBe(revision);
  });
});
