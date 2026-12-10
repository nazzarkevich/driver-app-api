import type { ParcelType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class DeliveryPageQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page = 1;
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  excludeListId?: number;
}
export class DeliveryRevisionDto {
  @ApiProperty() @IsUUID() expectedRevision: string;
}
export class SaveDeliveryListDto extends DeliveryRevisionDto {
  @ApiProperty()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;
  @ApiProperty({ nullable: true })
  @ValidateIf((_o, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  responsibleUserId: number | null;
}
export class MembershipDto {
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) id: number;
  @IsUUID() membershipVersion: string;
}
export class AssignDeliveryParcelsDto {
  @ApiProperty({ nullable: true })
  @ValidateIf((_o, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  targetListId: number | null;
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique((parcel: MembershipDto) => parcel.id)
  @ValidateNested({ each: true })
  @Type(() => MembershipDto)
  parcels: MembershipDto[];
}
export class ResolveDeliverySelectionDto {
  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(Number.MAX_SAFE_INTEGER, { each: true })
  parcelIds: number[];
}
export interface DeliveryTotals {
  parcelCount: number;
  places: number;
  weightKg: number | null;
  outstanding: { currency: string; amount: string }[];
  hasUnknownBalance: boolean;
}
export interface DeliveryParcel {
  id: number;
  groupSize: number;
  parcelType: ParcelType;
  trackingNumber: string;
  recipientName: string;
  recipientPhone: string | null;
  address: string;
  postcode: string | null;
  region: string | null;
  places: number;
  weightKg: number | null;
  outstandingAmount: string | null;
  currency: string | null;
  paymentStatus: 'NotPaid' | 'PartiallyPaid' | 'Paid';
  listId: number | null;
  listName: string | null;
  membershipVersion: string;
}
