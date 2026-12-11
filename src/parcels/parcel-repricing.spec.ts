import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  DeliveryStatus,
  ParcelPaymentEntryKind,
  PaymentReconciliationState,
  Prisma,
  TariffPricingType,
} from '@prisma/client';
import { pricingTariff } from '../tariffs/pricing.fixture';
import { parcelPricingFixture } from './parcel-pricing.fixture';

describe('repricing saved parcels', () => {
  it('creates a new snapshot and audit event while retaining the original charge history', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    const updated = await fixture.reprice({ weight: 10 });
    expect(updated).toMatchObject({
      price: 20,
      calculatedPrice: 20,
      paymentStatus: 'NotPaid',
      outstandingAmount: '20.00',
    });
    expect(fixture.prices).toHaveLength(2);
    expect(fixture.prices[0]).toMatchObject({
      baseAmount: 16,
      finalAmount: 16,
      weight: 8,
      isSelected: false,
    });
    expect(fixture.prices[1]).toMatchObject({
      baseAmount: 20,
      finalAmount: 20,
      weight: 10,
      isSelected: true,
    });
    const event = fixture.tx.auditLog.create.mock.calls[0][0].data;
    expect(event).toMatchObject({
      businessId: 3,
      userId: 7,
      metadata: {
        eventType: 'ParcelRepriced',
        details: { previousPrice: '16', price: '20', changeTypes: ['Weight'] },
      },
    });
  });

  it('keeps the agreed override and its attribution when only weight changes', async () => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], {
      priceOverride: 12,
      priceOverrideReason: 'Agreed discount',
    });
    await fixture.saveExisting();
    const updated = await fixture.reprice({ weight: 10 });
    expect(updated).toMatchObject({
      price: 12,
      calculatedPrice: 20,
      isPriceOverridden: true,
    });
    expect(fixture.prices[1]).toMatchObject({
      finalAmount: 12,
      baseAmount: 20,
      changeReason: 'Agreed discount',
      changedByUserId: 7,
    });
  });

  it('removes an override only with an explicit reset and reason', async () => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], {
      priceOverride: 12,
      priceOverrideReason: 'Discount',
    });
    await fixture.saveExisting();
    await expect(
      fixture.reprice({ priceOverride: null }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.prices).toHaveLength(1);
    const updated = await fixture.reprice({
      priceOverride: null,
      priceOverrideReason: 'Return to tariff',
    });
    expect(updated).toMatchObject({ price: 16, isPriceOverridden: false });
    expect(fixture.prices[1]).toMatchObject({
      changeReason: null,
      changedByUserId: null,
    });
    expect(
      fixture.tx.auditLog.create.mock.calls[0][0].data.metadata.details
        .changeTypes,
    ).toContain('OverrideRemoved');
  });

  it('clears the old override when selecting another tariff', async () => {
    const fixture = parcelPricingFixture([
      pricingTariff(),
      pricingTariff({
        id: 2,
        name: 'Express',
        pricingType: TariffPricingType.Fixed,
        minimumPrice: 30,
      }),
    ]);
    Object.assign(fixture.body.parcels[0], {
      priceOverride: 12,
      priceOverrideReason: 'Old discount',
    });
    await fixture.saveExisting();
    const updated = await fixture.reprice({ tariffId: 2, priceOverride: null });
    expect(updated).toMatchObject({
      price: 30,
      calculatedPrice: 30,
      isPriceOverridden: false,
    });
    expect(fixture.prices[1]).toMatchObject({
      tariffId: 2,
      tariffName: 'Express',
      changeReason: null,
      changedByUserId: null,
    });
  });

  it('does not rewrite existing snapshots when tariff names or rates change', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    fixture.tariffs[0].name = 'Renamed';
    fixture.tariffs[0].pricePerKg = new Prisma.Decimal(3);
    await fixture.reprice({ weight: 10 });
    expect(fixture.prices[0]).toMatchObject({
      tariffName: 'Standard',
      baseAmount: 16,
      finalAmount: 16,
    });
    expect(String(fixture.prices[0].pricePerKg)).toBe('2');
    expect(fixture.prices[1]).toMatchObject({
      tariffName: 'Renamed',
      baseAmount: 30,
    });
  });

  it.each([
    [
      'stale version',
      { expectedUpdatedAt: '2000-01-01T00:00:00Z', weight: 10 },
    ],
    ['missing reason', { priceOverride: 12 }],
    [
      'fractional penny',
      { priceOverride: 12.345, priceOverrideReason: 'Discount' },
    ],
  ])('rejects %s without changing price history', async (_label, change) => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    await expect(fixture.reprice(change)).rejects.toThrow();
    expect(fixture.prices).toHaveLength(1);
    expect(fixture.prices[0].isSelected).toBe(true);
    expect(fixture.rows[0].price).toBe(16);
    expect(fixture.committed).not.toHaveBeenCalled();
  });

  it('rejects a currency change before replacing the selected price', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    fixture.tariffs[0].business.currency = 'EUR';
    await expect(fixture.reprice({ weight: 10 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(fixture.prices).toHaveLength(1);
    expect(fixture.rows[0].paymentCurrency).toBe('GBP');
  });

  it('rejects repricing while the historic payment balance needs reconciliation', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    fixture.rows[0].paymentReconciliationState =
      PaymentReconciliationState.RequiresReconciliation;
    await expect(fixture.reprice({ weight: 10 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(fixture.prices).toHaveLength(1);
  });

  it('does not reduce the charge below net collections after reversals', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    fixture.payments.push(
      {
        parcelId: 1,
        kind: ParcelPaymentEntryKind.Collection,
        amount: new Prisma.Decimal(16),
      },
      {
        parcelId: 1,
        kind: ParcelPaymentEntryKind.Reversal,
        amount: new Prisma.Decimal(6),
      },
    );
    await expect(
      fixture.reprice({ priceOverride: 9.99, priceOverrideReason: 'Discount' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(fixture.prices).toHaveLength(1);
    const updated = await fixture.reprice({
      priceOverride: 10,
      priceOverrideReason: 'Discount',
    });
    expect(updated).toMatchObject({
      price: 10,
      collectedAmount: '10.00',
      outstandingAmount: '0.00',
      paymentStatus: 'Paid',
    });
    expect(fixture.payments).toHaveLength(2);
  });

  it.each([
    [0, 'NotPaid'],
    [5, 'PartiallyPaid'],
    [20, 'Paid'],
  ])(
    'recomputes payment status with %s already collected',
    async (amount, status) => {
      const fixture = parcelPricingFixture();
      await fixture.saveExisting();
      if (amount)
        fixture.payments.push({
          parcelId: 1,
          kind: ParcelPaymentEntryKind.Collection,
          amount: new Prisma.Decimal(amount),
        });
      const updated = await fixture.reprice({ weight: 10 });
      expect(updated.paymentStatus).toBe(status);
      expect(updated.collectedAmount).toBe(Number(amount).toFixed(2));
      expect(updated.outstandingAmount).toBe((20 - Number(amount)).toFixed(2));
    },
  );

  it('allows a zero-charge override on an unpaid parcel without creating payment entries', async () => {
    const fixture = parcelPricingFixture();
    await fixture.saveExisting();
    const updated = await fixture.reprice({
      priceOverride: 0,
      priceOverrideReason: 'Complimentary service',
    });
    expect(updated).toMatchObject({
      price: 0,
      paymentStatus: 'Paid',
      outstandingAmount: '0.00',
    });
    expect(fixture.payments).toHaveLength(0);
  });

  it.each([DeliveryStatus.Delivered, DeliveryStatus.Returned])(
    'rejects repricing a terminal parcel: %s',
    async (deliveryStatus) => {
      const fixture = parcelPricingFixture();
      await fixture.saveExisting();
      fixture.rows[0].deliveryStatus = deliveryStatus;
      await expect(fixture.reprice({ weight: 10 })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(fixture.prices).toHaveLength(1);
    },
  );
});
