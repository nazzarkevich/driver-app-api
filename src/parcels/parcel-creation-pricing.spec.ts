import { BadRequestException, ConflictException } from '@nestjs/common';
import { ParcelType, Prisma, TariffPricingType } from '@prisma/client';
import { pricingTariff } from '../tariffs/pricing.fixture';
import { staffActor } from '../test/staff-actor';
import { parcelPricingFixture } from './parcel-pricing.fixture';

describe('parcel pricing at persisted creation', () => {
  it('saves the quoted price using the real tariff calculator and snapshots its inputs', async () => {
    const fixture = parcelPricingFixture();
    const quote = await fixture.tariffService.findPriceOptions(staffActor, {
      originCountryId: 1,
      destinationCountryId: 2,
      weight: 8,
      parcelType: ParcelType.Regular,
    });
    const [created] = await fixture.create();
    expect(quote.options[0].calculatedPrice).toBe(16);
    expect(created).toMatchObject({
      price: 16,
      calculatedPrice: 16,
      paymentCurrency: 'GBP',
      paymentStatus: 'NotPaid',
      collectedAmount: '0.00',
      outstandingAmount: '16.00',
    });
    expect(fixture.prices[0]).toMatchObject({
      baseAmount: 16,
      finalAmount: 16,
      weight: 8,
      tariffId: 1,
      tariffGroupId: 11,
      tariffName: 'Standard',
      tariffGroupName: 'UK to Ukraine',
      currency: 'GBP',
      originCountryId: 1,
      destinationCountryId: 2,
      isSelected: true,
      isOverridden: false,
    });
    expect(String(fixture.prices[0].pricePerKg)).toBe('2');
    expect(fixture.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      }),
    );
  });

  it('recalculates at save time if the tariff changed after the quote', async () => {
    const fixture = parcelPricingFixture();
    const quote = await fixture.tariffService.findPriceOptions(staffActor, {
      originCountryId: 1,
      destinationCountryId: 2,
      weight: 8,
      parcelType: ParcelType.Regular,
    });
    fixture.tariffs[0].pricePerKg = new Prisma.Decimal(3);
    fixture.body.parcels[0].price = quote.options[0].calculatedPrice;
    fixture.body.parcels[0].calculatedPrice = 0.01;
    fixture.body.parcels[0].currency = 'USD';
    const [created] = await fixture.create();
    expect(created).toMatchObject({
      price: 24,
      calculatedPrice: 24,
      paymentCurrency: 'GBP',
    });
    expect(fixture.prices[0].baseAmount).toBe(24);
  });

  it('rejects a tariff deactivated after quoting before recording a price or completing the transaction', async () => {
    const fixture = parcelPricingFixture();
    fixture.tariffs[0].isActive = false;
    await expect(
      fixture.service.createBulk(
        staffActor,
        fixture.body,
        'inactive-tariff-key',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.tx.parcel.create).not.toHaveBeenCalled();
    expect(fixture.tx.parcelCreationRequest.create).not.toHaveBeenCalled();
    expect(fixture.committed).not.toHaveBeenCalled();
  });

  it('preserves an explicit discount override with its reason, actor and original calculated price', async () => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], {
      priceOverride: 12.75,
      priceOverrideReason: '  Agreed customer discount  ',
    });
    await fixture.create();
    expect(fixture.rows[0]).toMatchObject({
      price: 12.75,
      calculatedPrice: 16,
      isPriceOverridden: true,
    });
    expect(fixture.prices[0]).toMatchObject({
      baseAmount: 16,
      finalAmount: 12.75,
      isOverridden: true,
      changeReason: 'Agreed customer discount',
      changedByUserId: 7,
    });
  });

  it.each([
    ['missing reason', { priceOverride: 12 }],
    ['blank reason', { priceOverride: 12, priceOverrideReason: '  ' }],
    [
      'fractional penny',
      { priceOverride: 12.345, priceOverrideReason: 'Discount' },
    ],
  ])('rejects an override with %s', async (_label, override) => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], override);
    await expect(fixture.create()).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.tx.parcel.create).not.toHaveBeenCalled();
    expect(fixture.tx.parcelPrice.create).not.toHaveBeenCalled();
    expect(fixture.audit.log).not.toHaveBeenCalled();
  });

  it.each(['Cash', 'BankTransfer'])(
    'records full %s collection using the final overridden amount, not the base quote',
    async (method) => {
      const fixture = parcelPricingFixture();
      Object.assign(fixture.body.parcels[0], {
        priceOverride: 12.75,
        priceOverrideReason: 'Discount',
        paymentCollection: { type: 'Full', payerParty: 'Recipient', method },
        paidBy: 'Recipient',
      });
      const [created] = await fixture.create();
      expect(created).toMatchObject({
        price: 12.75,
        paymentStatus: 'Paid',
        collectedAmount: '12.75',
        outstandingAmount: '0.00',
      });
      expect(fixture.payments[0]).toMatchObject({
        currency: 'GBP',
        method,
        payerParty: 'Recipient',
        collectorId: 7,
        recordedById: 7,
        parcelPriceId: 101,
      });
      expect(fixture.payments[0].amount.toFixed(2)).toBe('12.75');
    },
  );

  it('records a partial collection without losing cents', async () => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], {
      paymentCollection: {
        type: 'Partial',
        amount: '4.15',
        payerParty: 'Sender',
        method: 'Cash',
      },
    });
    const [created] = await fixture.create();
    expect(created).toMatchObject({
      paymentStatus: 'PartiallyPaid',
      collectedAmount: '4.15',
      outstandingAmount: '11.85',
    });
  });

  it.each(['0', '-1', '16', '17', '1.005'])(
    'rejects invalid partial amount %s before writing a parcel',
    async (amount) => {
      const fixture = parcelPricingFixture();
      fixture.body.parcels[0].paymentCollection = {
        type: 'Partial',
        amount,
        payerParty: 'Sender',
      };
      await expect(fixture.create()).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(fixture.tx.parcel.create).not.toHaveBeenCalled();
    },
  );

  it('rejects a client-specified full collection amount', async () => {
    const fixture = parcelPricingFixture();
    fixture.body.parcels[0].paymentCollection = {
      type: 'Full',
      amount: '0.01',
      payerParty: 'Sender',
    };
    await expect(fixture.create()).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['tariff', 'override'])(
    'marks a zero-charge %s as paid without inventing a collection',
    async (mode) => {
      const fixture = parcelPricingFixture(
        mode === 'tariff'
          ? [
              pricingTariff({
                pricingType: TariffPricingType.Fixed,
                minimumPrice: 0,
              }),
            ]
          : undefined,
      );
      if (mode === 'override')
        Object.assign(fixture.body.parcels[0], {
          priceOverride: 0,
          priceOverrideReason: 'Complimentary service',
        });
      const [created] = await fixture.create();
      expect(created).toMatchObject({
        price: 0,
        paymentStatus: 'Paid',
        collectedAmount: '0.00',
        outstandingAmount: '0.00',
      });
      expect(fixture.payments).toHaveLength(0);
    },
  );

  it('does not collect money for a zero-charge parcel', async () => {
    const fixture = parcelPricingFixture([
      pricingTariff({ pricingType: TariffPricingType.Fixed, minimumPrice: 0 }),
    ]);
    fixture.body.parcels[0].paymentCollection = {
      type: 'Full',
      payerParty: 'Sender',
    };
    await expect(fixture.create()).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.tx.parcel.create).not.toHaveBeenCalled();
  });

  it('keeps parcel prices independent within a group and replays without new prices or payments', async () => {
    const fixture = parcelPricingFixture();
    fixture.body.parcels.push({
      ...fixture.body.parcels[0],
      weight: 10,
      priceOverride: 18,
      priceOverrideReason: 'Group discount',
      paymentCollection: { type: 'Full', payerParty: 'Sender' },
    });
    const first = await fixture.service.createBulk(
      staffActor,
      fixture.body,
      'pricing-group-key',
    );
    fixture.tariffs[0].pricePerKg = new Prisma.Decimal(100);
    const replay = await fixture.service.createBulk(
      staffActor,
      fixture.body,
      'pricing-group-key',
    );
    expect(first.map((parcel) => parcel.price)).toEqual([16, 18]);
    expect(replay.map((parcel) => parcel.price)).toEqual([16, 18]);
    expect(fixture.prices).toHaveLength(2);
    expect(fixture.payments).toHaveLength(1);
    expect(fixture.audit.log).toHaveBeenCalledTimes(1);
    await expect(
      fixture.service.createBulk(
        staffActor,
        {
          ...fixture.body,
          parcels: [{ ...fixture.body.parcels[0], weight: 11 }],
        },
        'pricing-group-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not finish a mixed shipment if a later parcel has invalid pricing', async () => {
    const fixture = parcelPricingFixture();
    fixture.body.parcels.push({ ...fixture.body.parcels[0], tariffId: 999 });
    await expect(
      fixture.service.createBulk(staffActor, fixture.body, 'invalid-group-key'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.committed).not.toHaveBeenCalled();
    expect(fixture.tx.parcelCreationRequest.create).not.toHaveBeenCalled();
    expect(fixture.audit.log).not.toHaveBeenCalled();
  });
});
