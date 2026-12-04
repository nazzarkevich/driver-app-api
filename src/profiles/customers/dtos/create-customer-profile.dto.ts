import { NotificationConsentDto } from './notification-consent.dto';
import { Gender } from '@prisma/client';
import {
  IsArray,
  IsOptional,
  IsString,
  IsNotEmpty,
  IsEnum,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

import { CreateAddressDto } from 'src/dtos/create-address.dto';
import { CreatePhoneDto } from 'src/dtos/create-phone.dto';
import { CreateCustomerNovaPostAddressDto } from './customer-nova-post-address.dto';

export class CreateCustomerProfileDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationConsentDto)
  whatsappParcelStatusConsent?: NotificationConsentDto;

  @IsString()
  @IsNotEmpty()
  firstName: string;

  @IsString()
  @IsNotEmpty()
  lastName: string;

  @ValidateIf(
    (o) => o.gender !== null && o.gender !== undefined && o.gender !== '',
  )
  @IsEnum(Gender)
  gender?: Gender;

  @ValidateNested()
  @Type(() => CreatePhoneDto)
  @IsNotEmpty()
  phoneNumber: CreatePhoneDto;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateAddressDto)
  addresses?: CreateAddressDto[];

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateCustomerNovaPostAddressDto)
  novaPostAddresses?: CreateCustomerNovaPostAddressDto[];
}
