import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateBulkParcelsDto } from './dtos/create-bulk-parcels.dto';
import { UpdateParcelDto } from './dtos/update-parcel.dto';
import { ParcelPriceOptionsDto } from './dtos/parcel-price-options.dto';

describe('pricing request validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const parcel = { weight: 8, parcelType: 'Regular', tariffId: 1 };
  const body = {
    senderId: 1,
    recipientId: 2,
    origin: { type: 'CustomerAddress', addressId: 11 },
    destination: { type: 'CustomerAddress', addressId: 21 },
    parcels: [parcel],
  };
  const transform = (value: any, metatype: any) =>
    pipe.transform(value, { type: 'body', metatype });

  it.each([0, -1, NaN, Infinity])(
    'rejects invalid creation weight %s',
    async (weight) => {
      await expect(
        transform(
          { ...body, parcels: [{ ...parcel, weight }] },
          CreateBulkParcelsDto,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it.each([-1, NaN, Infinity])(
    'rejects invalid manual price %s for creation and editing',
    async (priceOverride) => {
      await expect(
        transform(
          { ...body, parcels: [{ ...parcel, priceOverride }] },
          CreateBulkParcelsDto,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        transform(
          { expectedUpdatedAt: '2026-12-01T12:00:00Z', priceOverride },
          UpdateParcelDto,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('strips client-calculated charges, currency and unsupported discounts before invoking business logic', async () => {
    const result = await transform(
      {
        ...body,
        currency: 'USD',
        parcels: [
          {
            ...parcel,
            price: 0.01,
            calculatedPrice: 0.01,
            paymentCurrency: 'USD',
            discountAmount: 99,
          },
        ],
      },
      CreateBulkParcelsDto,
    );
    expect(result.currency).toBeUndefined();
    expect(result.parcels[0]).not.toHaveProperty('price');
    expect(result.parcels[0]).not.toHaveProperty('calculatedPrice');
    expect(result.parcels[0]).not.toHaveProperty('paymentCurrency');
    expect(result.parcels[0]).not.toHaveProperty('discountAmount');
  });
  it('keeps explicit zero overrides and null override resets distinct', async () => {
    const created = await transform(
      {
        ...body,
        parcels: [
          { ...parcel, priceOverride: 0, priceOverrideReason: 'Free service' },
        ],
      },
      CreateBulkParcelsDto,
    );
    expect(created.parcels[0].priceOverride).toBe(0);
    const edited = await transform(
      {
        expectedUpdatedAt: '2026-12-01T12:00:00Z',
        priceOverride: null,
        priceOverrideReason: 'Reset',
      },
      UpdateParcelDto,
    );
    expect(edited.priceOverride).toBeNull();
  });
  it.each([0, -1, NaN, Infinity])(
    'rejects invalid quote weight %s even if no tariffs exist',
    async (weight) => {
      await expect(
        transform(
          {
            originCountryId: 1,
            destinationCountryId: 2,
            parcelType: 'Regular',
            weight,
          },
          ParcelPriceOptionsDto,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});
