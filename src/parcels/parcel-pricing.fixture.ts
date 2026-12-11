import { DeliveryStatus, PaymentReconciliationState } from '@prisma/client';
import { ParcelsService } from './parcels.service';
import { TariffsService } from '../tariffs/tariffs.service';
import { matchesPricingWhere, pricingTariff } from '../tariffs/pricing.fixture';
import { staffActor } from '../test/staff-actor';

export const priceVersion = new Date('2026-12-01T12:00:00Z');

export function parcelPricingFixture(tariffs = [pricingTariff()]) {
  const rows: any[] = [];
  const prices: any[] = [];
  const payments: any[] = [];
  let previousRequest: any;
  const readParcel = (id: number) => {
    const row = rows.find((item) => item.id === id);
    return row
      ? {
          ...row,
          selectedPrice: prices.find((item) => item.id === row.selectedPriceId),
          paymentEntries: payments.filter((entry) => entry.parcelId === id),
        }
      : null;
  };
  const tx: any = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ currency: 'GBP' }),
    },
    tariff: {
      findFirst: jest.fn(
        async ({ where }) =>
          tariffs.find((tariff) => matchesPricingWhere(tariff, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }) =>
        tariffs.filter((tariff) => matchesPricingWhere(tariff, where)),
      ),
    },
    country: { findUnique: jest.fn().mockResolvedValue({ id: 2 }) },
    shipment: { create: jest.fn().mockResolvedValue({}) },
    parcelCreationRequest: {
      findUnique: jest.fn(async () => previousRequest),
      create: jest.fn(async ({ data }) => {
        previousRequest = data;
        return data;
      }),
    },
    parcel: {
      create: jest.fn(async ({ data }) => {
        const row = {
          ...data,
          id: rows.length + 1,
          isDeleted: false,
          updatedAt: priceVersion,
        };
        rows.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }) => {
        Object.assign(
          rows.find((row) => row.id === where.id),
          data,
        );
        return readParcel(where.id);
      }),
      findUnique: jest.fn(async ({ where }) => readParcel(where.id)),
      findUniqueOrThrow: jest.fn(async ({ where }) => readParcel(where.id)),
      findFirst: jest.fn(async ({ where }) => {
        const row = readParcel(where.id);
        return row && matchesPricingWhere(row, where) ? row : null;
      }),
      findMany: jest.fn(async ({ where }) =>
        rows
          .filter(
            (row) =>
              row.businessId === where.businessId &&
              where.id.in.includes(row.id),
          )
          .map((row) => readParcel(row.id)),
      ),
      count: jest.fn(
        async ({ where }) =>
          rows.filter((row) => matchesPricingWhere(row, where)).length,
      ),
    },
    parcelPrice: {
      create: jest.fn(async ({ data }) => {
        const price = { ...data, id: prices.length + 101 };
        prices.push(price);
        return price;
      }),
      update: jest.fn(async ({ where, data }) =>
        Object.assign(
          prices.find((price) => price.id === where.id),
          data,
        ),
      ),
    },
    parcelPaymentEntry: {
      create: jest.fn(async ({ data }) => {
        const entry = { ...data, id: payments.length + 201 };
        payments.push(entry);
        return entry;
      }),
      findMany: jest.fn(async ({ where }) =>
        payments.filter((entry) => entry.parcelId === where.parcelId),
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const committed = jest.fn();
  const prisma: any = {
    ...tx,
    $transaction: jest.fn(async (action) => {
      const result = await action(tx);
      committed();
      return result;
    }),
  };
  const tariffService = new TariffsService(prisma);
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new ParcelsService(
    prisma,
    {} as any,
    tariffService,
    audit as any,
  );
  const internals = service as any;
  internals.validateParcelProfiles = jest.fn().mockResolvedValue({
    senderPhoneNumber: '+44123456',
    recipientPhoneNumber: '+380671234567',
  });
  internals.resolveParcelLocation = jest.fn(
    async (_tx, _location, _id, _business, _phone, side) => ({
      countryId: side === 'Origin' ? 1 : 2,
      countryIsoCode: side === 'Origin' ? 'GB' : 'UA',
      type: 'CustomerAddress',
      addressId: side === 'Origin' ? 11 : 21,
      snapshot: {
        type: 'CustomerAddress',
        countryIsoCode: side === 'Origin' ? 'GB' : 'UA',
        postcode: side === 'Origin' ? 'SW1A 1AA' : undefined,
      },
    }),
  );
  internals.generateTrackingNumber = jest.fn(
    async () => `TEST-${rows.length + 1}`,
  );
  const body: any = {
    senderId: 1,
    recipientId: 2,
    origin: { type: 'CustomerAddress', addressId: 11 },
    destination: { type: 'CustomerAddress', addressId: 21 },
    parcels: [
      {
        weight: 8,
        parcelType: 'Regular',
        tariffId: 1,
        initialDeliveryStatus: DeliveryStatus.AwaitingPickup,
      },
    ],
  };
  const create = () => service.createBulk(staffActor, body);
  const reprice = (attrs: any) =>
    service.update(
      1,
      { expectedUpdatedAt: priceVersion.toISOString(), ...attrs },
      3,
      staffActor,
    );
  const saveExisting = async () => {
    await create();
    rows[0].paymentReconciliationState = PaymentReconciliationState.Reconciled;
    committed.mockClear();
    audit.log.mockClear();
    tx.auditLog.create.mockClear();
  };
  return {
    service,
    tariffService,
    body,
    tx,
    prisma,
    rows,
    prices,
    payments,
    tariffs,
    audit,
    committed,
    create,
    reprice,
    saveExisting,
  };
}
