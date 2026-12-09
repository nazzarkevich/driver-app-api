import {
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  IsOptional,
  MaxLength,
  MinLength,
  IsInt,
  Min,
} from 'class-validator';
import { UserType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { CreateUserDto } from './create-user.dto';
import { ApiProperty, PickType } from '@nestjs/swagger';

export class RegisterStaffDto extends PickType(CreateUserDto, [
  'email',
  'password',
  'firstName',
  'lastName',
] as const) {
  @ApiProperty({
    required: false,
    default: UserType.Customer,
    enum: [
      UserType.InternationalDriver,
      UserType.ParcelCourier,
      UserType.Manager,
      UserType.Customer,
    ],
  })
  @IsOptional()
  @IsIn([
    UserType.InternationalDriver,
    UserType.ParcelCourier,
    UserType.Manager,
    UserType.Customer,
  ])
  type: UserType = UserType.Customer;

  @IsOptional()
  @IsIn(['admin', 'tablet'])
  app?: 'admin' | 'tablet';

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  firstName: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  lastName: string;

  @MinLength(8)
  @MaxLength(128)
  @Matches(/[A-Z]/)
  @Matches(/\d/)
  @Matches(/[!@#$%^&*(),.?":{}|<>]/)
  password: string;

  @ApiProperty({ example: '+380', required: true })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\+[1-9]\d{0,3}$/)
  countryCode: string;

  @ApiProperty({ example: '501234567', required: true })
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.replace(/[\s()-]/g, '').replace(/^0/, '')
      : value,
  )
  @IsString()
  @Matches(/^\d{6,14}$/)
  phoneNumber: string;
}

export class ApproveStaffDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  customerProfileId?: number;

  @ApiProperty({
    enum: [
      UserType.InternationalDriver,
      UserType.ParcelCourier,
      UserType.Manager,
      UserType.Customer,
    ],
  })
  @IsIn([
    UserType.InternationalDriver,
    UserType.ParcelCourier,
    UserType.Manager,
    UserType.Customer,
  ])
  type: UserType;
}
