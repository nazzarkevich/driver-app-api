import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ParcelType, TariffPricingType } from '@prisma/client';
import { pricingTariff } from '../tariffs/pricing.fixture';
import { CreateBulkParcelsDto } from './dtos/create-bulk-parcels.dto';
import { normalizeParcelMoneyAmount } from './parcel-money-amount';
import { parcelPricingFixture } from './parcel-pricing.fixture';

const fixture = () =>
  parcelPricingFixture([
    pricingTariff({
      parcelType: null,
      pricingType: TariffPricingType.Fixed,
      minimumPrice: 5,
    }),
  ]);

describe('money parcel contents', () => {
  it.each([0.01, 1000.5, 99999999.99])('accepts %s', (amount) => {
    expect(normalizeParcelMoneyAmount(ParcelType.Money, amount)).toBe(amount);
  });
  it.each([undefined, null, 0, -1, NaN, Infinity, 1.001, 100000000])(
    'rejects invalid principal %s',
    (amount) => {
      expect(() =>
        normalizeParcelMoneyAmount(ParcelType.Money, amount),
      ).toThrow(BadRequestException);
    },
  );
  it('rejects amounts on other parcel types', () => {
    expect(() => normalizeParcelMoneyAmount(ParcelType.Regular, 10)).toThrow(
      BadRequestException,
    );
    expect(
      normalizeParcelMoneyAmount(ParcelType.Regular, undefined),
    ).toBeNull();
  });
  it.each([undefined, null, 0, -1, 1.001, 100000000])(
    'validates nested HTTP input %s',
    async (amount) => {
      const f = fixture();
      f.body.parcels[0] = {
        ...f.body.parcels[0],
        parcelType: 'Money',
        parcelMoneyAmount: amount,
      };
      const pipe = new ValidationPipe({ whitelist: true, transform: true });
      await expect(
        pipe.transform(f.body, {
          type: 'body',
          metatype: CreateBulkParcelsDto,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('stores and returns principal without adding it to delivery charges or collected payments', async () => {
    const f = fixture();
    Object.assign(f.body.parcels[0], {
      parcelType: 'Money',
      parcelMoneyAmount: 1000.5,
      paymentCollection: { type: 'Full', method: 'Cash', payerParty: 'Sender' },
    });
    const [created] = await f.create();
    expect(created).toMatchObject({
      parcelMoneyAmount: 1000.5,
      price: 5,
      collectedAmount: '5.00',
      outstandingAmount: '0.00',
    });
    expect(f.rows[0].parcelMoneyAmount).toBe(1000.5);
    expect(String(f.payments[0].amount)).toBe('5');
  });
  it('rejects missing principal before completing a creation transaction', async () => {
    const f = fixture();
    f.body.parcels[0].parcelType = 'Money';
    await expect(f.create()).rejects.toBeInstanceOf(BadRequestException);
    expect(f.committed).not.toHaveBeenCalled();
    expect(f.tx.parcel.create).not.toHaveBeenCalled();
  });
  it('updates principal without repricing or changing payment entries', async () => {
    const f = fixture();
    Object.assign(f.body.parcels[0], {
      parcelType: 'Money',
      parcelMoneyAmount: 100,
    });
    await f.saveExisting();
    const prices = f.prices.map((price) => ({ ...price }));
    const updated = await f.reprice({ parcelMoneyAmount: 250.25 });
    expect(updated).toMatchObject({ parcelMoneyAmount: 250.25, price: 5 });
    expect(f.prices).toEqual(prices);
    expect(f.payments).toEqual([]);
    await expect(f.reprice({ parcelMoneyAmount: null })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
  it('requires principal when entering Money and clears it when leaving', async () => {
    const f = fixture();
    await f.saveExisting();
    await expect(
      f.reprice({ parcelType: ParcelType.Money }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await f.reprice({ parcelType: ParcelType.Money, parcelMoneyAmount: 100 });
    expect(f.rows[0].parcelMoneyAmount).toBe(100);
    await f.reprice({ parcelType: ParcelType.Regular });
    expect(f.rows[0].parcelMoneyAmount).toBeNull();
  });
  it('allows unrelated edits of legacy Money parcels without contents', async () => {
    const f = fixture();
    await f.saveExisting();
    Object.assign(f.rows[0], {
      parcelType: ParcelType.Money,
      parcelMoneyAmount: null,
    });
    await expect(f.reprice({ isDamaged: true })).resolves.toMatchObject({
      isDamaged: true,
      parcelMoneyAmount: null,
    });
  });
});
