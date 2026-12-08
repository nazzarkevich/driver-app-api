import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class RegisterCustomerDto {
  @ApiProperty({ example: '07950999888', description: 'Phone number' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  phone: string;

  @ApiProperty({ example: '+44', description: 'Phone country code' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(12)
  countryCode: string;

  @ApiProperty({
    example: 'jane@example.com',
    description:
      'Optional login email; must match the verified identity, never the customer profile',
    required: false,
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiProperty({ example: 'Jane', required: false })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  firstName?: string;

  @ApiProperty({ example: 'Doe', required: false })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  lastName?: string;
}
