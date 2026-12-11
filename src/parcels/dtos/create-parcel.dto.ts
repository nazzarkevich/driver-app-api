import { ParcelPickupDto } from './parcel-pickup.dto';
import { DeliveryStatus, ParcelType, PaymentParty } from '@prisma/client';
import {
  Max,
  ValidateIf,
  IsOptional,
  IsNumber,
  IsEnum,
  IsNotEmpty,
  ValidateNested,
  IsInt,
  Min,
  IsEmpty,
  IsString,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ParcelDestinationDto } from './parcel-destination.dto';
import { CashCollectionDto } from './cash-collection.dto';

export class CreateParcelDto {
  @ValidateNested()
  @Type(() => ParcelPickupDto)
  @IsOptional()
  pickup?: ParcelPickupDto;

  @IsNumber()
  @Min(0.001)
  weight: number;

  @ValidateIf(
    (dto, value) => dto.parcelType === ParcelType.Money || value != null,
  )
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  parcelMoneyAmount?: number;

  @IsEnum(ParcelType)
  @IsNotEmpty()
  parcelType: ParcelType;

  @IsEmpty({ message: 'paymentStatus must be changed through payment actions' })
  paymentStatus?: never;

  @IsEnum(DeliveryStatus)
  @IsOptional()
  initialDeliveryStatus?: DeliveryStatus;

  @IsEnum(PaymentParty)
  @IsOptional()
  paidBy?: PaymentParty;

  @IsNumber()
  @IsNotEmpty()
  senderId: number;

  @IsNumber()
  @IsNotEmpty()
  recipientId: number;

  @IsNumber()
  @IsOptional()
  journeyId: number;

  @ValidateNested()
  @Type(() => ParcelDestinationDto)
  @IsNotEmpty()
  origin: ParcelDestinationDto;

  @ValidateNested()
  @Type(() => ParcelDestinationDto)
  @IsNotEmpty()
  destination: ParcelDestinationDto;

  @IsInt()
  @IsNotEmpty()
  tariffId: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  priceOverride?: number;

  @IsString()
  @MaxLength(1000)
  @IsOptional()
  priceOverrideReason?: string;

  @ValidateNested()
  @Type(() => CashCollectionDto)
  @IsOptional()
  paymentCollection?: CashCollectionDto;

  /** @deprecated Use paymentCollection. */
  @ValidateNested()
  @Type(() => CashCollectionDto)
  @IsOptional()
  cashCollection?: CashCollectionDto;
}
