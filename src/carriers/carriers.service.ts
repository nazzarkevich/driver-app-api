import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { UserType } from '@prisma/client';

import { Pagination } from 'src/dtos/pagination.dto';
import { CarrierDto } from './dtos/carrier.dto';

const USER_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  isBlocked: true,
  type: true,
  phoneNumber: {
    select: {
      number: true,
      countryCode: true,
    },
  },
  imageUrl: {
    select: {
      id: true,
      url: true,
    },
  },
  courierProfile: {
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  driverProfile: {
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
    },
  },
};

@Injectable()
export class CarriersService {
  constructor(private readonly prismaService: PrismaService) {}
  async findAll(
    page: number,
    search: string | undefined,
    businessId: number,
    filters: { type?: 'driver' | 'courier'; isBlocked?: boolean } = {},
  ): Promise<Pagination<CarrierDto>> {
    const where: any = {
      isDeleted: false,
      businessId,
      staffApprovalStatus: 'Approved',
      ...(filters.type
        ? {
            type:
              filters.type === 'driver'
                ? UserType.InternationalDriver
                : UserType.ParcelCourier,
          }
        : {}),
      ...(filters.isBlocked === undefined
        ? {}
        : { isBlocked: filters.isBlocked }),
      OR: [
        {
          type: UserType.InternationalDriver,
          driverProfile: { is: { isDeleted: false } },
        },
        {
          type: UserType.ParcelCourier,
          courierProfile: { is: { isDeleted: false } },
        },
      ],
    };

    if (search) {
      where.AND = [
        {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            {
              phoneNumber: {
                number: { contains: search, mode: 'insensitive' },
              },
            },
          ],
        },
      ];
    }

    const [usersWithPagination, metadata] =
      await this.prismaService.paginated.user
        .paginate({
          where,
          select: USER_SELECT,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
        .withPages({ page });

    const carriers = usersWithPagination.map((user) => {
      const isDriver = user.type === UserType.InternationalDriver;
      const profile = isDriver ? user.driverProfile : user.courierProfile;

      return new CarrierDto({
        id: profile?.id,
        type: isDriver ? 'driver' : 'courier',
        userId: user.id,
        user: {
          id: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          isBlocked: user.isBlocked,
          phoneNumber: user.phoneNumber,
          imageUrl: user.imageUrl,
        },
        createdAt: profile?.createdAt,
        updatedAt: profile?.updatedAt,
      });
    });

    return {
      items: carriers,
      ...metadata,
    };
  }
}
