import { ApiProperty } from '@nestjs/swagger';
import { UserType, Gender, StaffApprovalStatus } from '@prisma/client';
import { Expose } from 'class-transformer';

@Expose()
export class UserDto {
  @ApiProperty({
    example: '3',
    description: 'Users id',
  })
  id: number;

  @ApiProperty({
    example: false,
    description: 'Whether the user is an admin',
  })
  isAdmin: boolean;

  @ApiProperty({
    example: false,
    description: 'Whether the user is a super admin',
  })
  isSuperAdmin: boolean;

  @ApiProperty({
    example: 'john@gmail.com',
    description: 'Users email address',
    nullable: true,
  })
  email: string | null;

  @ApiProperty({
    example: 'John',
    description: 'Users name',
  })
  firstName: string;

  @ApiProperty({
    example: 'Doe',
    description: 'Users last name',
  })
  lastName: string;

  // @ApiProperty({
  //   example: '07950 999 888',
  //   description: 'Users phone number',
  // })
  // phoneNumber: string;

  @ApiProperty({
    example: 'Manager',
    description: 'Users role',
  })
  type: UserType;
  staffApprovalStatus: StaffApprovalStatus;
  staffApprovedAt: Date | null;

  @ApiProperty({
    example: false,
    description: 'Users suspended status',
  })
  isBlocked: boolean;

  @ApiProperty({
    example: 'Male',
    description: 'Users gender',
  })
  gender?: Gender | null;

  @ApiProperty({
    description: 'When user was created',
  })
  createdAt: Date;

  @ApiProperty({
    description: 'When users details were updated',
  })
  updatedAt: Date;

  @ApiProperty({
    example: 45,
    description: 'Users driverProfileId',
  })
  driverProfileId?: number;

  @ApiProperty({
    example: 99,
    description: 'Users courierProfileId',
  })
  courierProfileId?: number;

  @ApiProperty({
    example: 5,
    description: 'Users customerProfileId',
  })
  customerProfileId: number;

  @ApiProperty({
    example: 15,
    description: 'Users businessId',
  })
  businessId: number;
  imageId: number;
  @ApiProperty({ required: false, nullable: true })
  avatarUrl?: string | null;
  phoneNumber?: { countryCode: string; number: string } | null;

  constructor(partial: any) {
    Object.assign(this, partial);
    if (partial?.driverProfile?.id && !partial.driverProfile.isDeleted) {
      this.driverProfileId = partial.driverProfile.id;
    }
    if (partial?.courierProfile?.id && !partial.courierProfile.isDeleted) {
      this.courierProfileId = partial.courierProfile.id;
    }
  }
}
