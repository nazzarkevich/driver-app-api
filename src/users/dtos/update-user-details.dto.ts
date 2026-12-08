import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
  IsEmpty,
} from 'class-validator';
import { Type } from 'class-transformer';
export class UserContactPhoneDto {
  @IsString()
  @MinLength(1)
  countryCode: string;
  @IsString()
  @MinLength(1)
  number: string;
}
export class UpdateUserDetailsDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  firstName?: string;
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lastName?: string;
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => UserContactPhoneDto)
  phoneNumber?: UserContactPhoneDto | null;
  @IsEmpty() password?: never;
  @IsEmpty() type?: never;
  @IsEmpty() isAdmin?: never;
  @IsEmpty() isSuperAdmin?: never;
  @IsEmpty() customerProfileId?: never;
  @IsEmpty() isBlocked?: never;
}
