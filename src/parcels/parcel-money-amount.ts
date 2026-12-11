import { BadRequestException } from '@nestjs/common';
import { ParcelType, Prisma } from '@prisma/client';

export function normalizeParcelMoneyAmount(
  parcelType: ParcelType,
  amount: number | null | undefined,
): number | null {
  if (parcelType !== ParcelType.Money) {
    if (amount != null) {
      throw new BadRequestException({
        code: 'PARCEL_MONEY_AMOUNT_NOT_ALLOWED',
        message: 'Money amount is only allowed for Money parcels',
      });
    }
    return null;
  }
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 99999999.99 ||
    new Prisma.Decimal(amount).decimalPlaces() > 2
  ) {
    throw new BadRequestException({
      code: 'PARCEL_MONEY_AMOUNT_INVALID',
      message:
        'Money parcels require a positive amount with at most two decimals, up to 99999999.99',
    });
  }
  return amount;
}
