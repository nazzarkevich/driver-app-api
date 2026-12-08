import { PrismaClient } from '@prisma/client';
import {
  financialRegressionQuery,
  financialRegressionExpected,
} from './report-sql.fixture';
// Opt in against a migrated Postgres database. This test performs SELECT only.
const databaseUrl = process.env.REPORTS_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)(
  'monthly report Postgres regression',
  () => {
    let prisma: PrismaClient;
    beforeAll(() => {
      prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    });
    afterAll(async () => prisma.$disconnect());
    it('separates currencies, excludes other businesses/deleted/out-of-window parcels, retains archives, reverses original methods, preserves credits and excludes money principal', async () => {
      const result = await prisma.$queryRaw<any[]>(financialRegressionQuery());
      expect(result).toHaveLength(financialRegressionExpected.length);
      for (const expected of financialRegressionExpected)
        expect(
          result.find((row) => row.currency === expected.currency),
        ).toMatchObject(expected);
    });
  },
);
