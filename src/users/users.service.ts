import { prepareApprovedCustomer } from './approve-customer-profile';
import { UserAvatarService } from './user-avatar.service';
import { AccountDetailsUpdater } from './account-details-updater';
import { UpdateUserDetailsDto } from './dtos/update-user-details.dto';
import { assertCanChangeUserAccess } from './user-access';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { UserDto } from './dtos/user.dto';
import { UpdateUserDto } from './dtos/update-user.dto';
import { Pagination } from 'src/dtos/pagination.dto';
import prismaWithPagination from 'src/prisma/prisma-client';
import {
  Prisma,
  AuditAction,
  UserType,
  StaffApprovalStatus,
} from '@prisma/client';
import {
  canManageStaff,
  canApproveStaff,
  STAFF_APPLICATION_TYPES,
  STAFF_TYPES,
} from './staff-access';
import { AuditService } from '../audit/audit.service';
import { UserRequestType } from './decorators/current-user.decorator';

@Injectable()
export class UsersService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly accountUpdater: AccountDetailsUpdater,
    private readonly avatars: UserAvatarService,
  ) {}

  async findOne(
    id: number,
    include?: Prisma.UserInclude,
    currentUser?: UserRequestType,
  ): Promise<UserDto> {
    const user = await this.prismaService.user.findFirst({
      where: {
        id,
        isDeleted: false,
        ...(currentUser ? { businessId: currentUser.businessId } : {}),
      },
      include,
    });

    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }

    return this.withAvatar(user);
  }

  private async withAvatar(user: any) {
    const avatarUrl = user.imageUrl?.url
      ? await this.avatars.urlFor(user.imageUrl.url, user.id, user.businessId)
      : null;
    return new UserDto({ ...user, avatarUrl });
  }

  async updateSelf(
    currentUser: UserRequestType,
    body: Record<string, unknown>,
  ) {
    const allowed = ['firstName', 'lastName', 'phoneNumber'];
    if (
      !body ||
      Array.isArray(body) ||
      typeof body !== 'object' ||
      Object.keys(body).some((key) => !allowed.includes(key))
    ) {
      throw new BadRequestException(
        'Only name and contact phone can be updated',
      );
    }
    const data: Prisma.UserUpdateInput = {};
    for (const key of ['firstName', 'lastName'] as const) {
      if (body[key] !== undefined) {
        if (
          typeof body[key] !== 'string' ||
          !body[key].trim() ||
          body[key].trim().length > 100
        ) {
          throw new BadRequestException(
            'Names must contain between 1 and 100 characters',
          );
        }
        data[key] = body[key].trim();
      }
    }
    let phone: { countryCode: string; number: string } | undefined;
    if (body.phoneNumber === null) data.phoneNumber = { disconnect: true };
    else if (body.phoneNumber !== undefined) {
      const input = body.phoneNumber as Record<string, unknown>;
      if (
        !input ||
        Array.isArray(input) ||
        typeof input !== 'object' ||
        Object.keys(input).some(
          (key) => !['countryCode', 'number'].includes(key),
        ) ||
        typeof input.countryCode !== 'string' ||
        typeof input.number !== 'string'
      ) {
        throw new BadRequestException('A complete contact phone is required');
      }
      const countryCode = input.countryCode.trim();
      let number = input.number.replace(/[\s()-]/g, '');
      if (
        (countryCode === '+380' || countryCode === '+44') &&
        number.startsWith('0')
      ) {
        number = number.slice(1);
      }
      if (
        !/^\+[1-9]\d{0,3}$/.test(countryCode) ||
        !/^\d+$/.test(number) ||
        countryCode.length - 1 + number.length < 7 ||
        countryCode.length - 1 + number.length > 15 ||
        (countryCode === '+380' && number.length !== 9) ||
        (countryCode === '+44' && number.length !== 10)
      ) {
        throw new BadRequestException('Contact phone format is invalid');
      }
      phone = { countryCode, number };
    }
    const updated = await this.prismaService.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          id: currentUser.id,
          businessId: currentUser.businessId,
          isDeleted: false,
        },
      });
      if (!user) throw new NotFoundException('User not found');
      if (phone) {
        const record = await tx.phone.upsert({
          where: { countryCode_number: phone },
          create: phone,
          update: {},
        });
        data.phoneNumber = { connect: { id: record.id } };
      }
      return tx.user.update({
        where: { id: user.id },
        data,
        include: {
          phoneNumber: true,
          imageUrl: true,
          business: true,
          driverProfile: true,
          courierProfile: true,
        },
      });
    });
    await this.auditService.log({
      userId: currentUser.id,
      businessId: currentUser.businessId,
      action: AuditAction.UPDATE,
      entityType: 'User',
      entityId: String(currentUser.id),
      description: 'Updated own contact profile',
      metadata: { updatedFields: Object.keys(body) },
    });
    return this.withAvatar(updated);
  }

  async findAll({
    page,
    currentUser,
    search,
    type,
    isBlocked,
    linkableCustomer,
  }: {
    page: number;
    currentUser: UserRequestType;
    search?: string;
    type?: UserType;
    isBlocked?: boolean;
    linkableCustomer?: boolean;
  }): Promise<Pagination<UserDto>> {
    const trimmedSearch = search?.trim();
    const compactPhone = trimmedSearch?.replace(/[\s().-]/g, '');
    const terms =
      compactPhone && /^\+?\d+$/.test(compactPhone)
        ? [compactPhone]
        : trimmedSearch?.split(/\s+/);
    const [usersWithPagination, metadata] = await prismaWithPagination.user
      .paginate({
        where: {
          businessId: currentUser.businessId,
          isDeleted: false,
          type,
          isBlocked,
          ...(linkableCustomer
            ? {
                type: UserType.Customer,
                isAdmin: false,
                isSuperAdmin: false,
                isBlocked: false,
                customerProfileId: null,
                authProfiles: { some: { provider: 'Supabase' as const } },
              }
            : {}),
          ...(trimmedSearch
            ? {
                AND: terms.map((term) => ({
                  OR: [
                    {
                      firstName: {
                        contains: term,
                        mode: 'insensitive' as const,
                      },
                    },
                    {
                      lastName: {
                        contains: term,
                        mode: 'insensitive' as const,
                      },
                    },
                    {
                      email: { contains: term, mode: 'insensitive' as const },
                    },
                    {
                      phoneNumber: {
                        OR: [
                          {
                            number: {
                              contains:
                                term
                                  .replace(/\D/g, '')
                                  .replace(/^0(?=\d{9,10}$)/, '') || term,
                            },
                          },
                          ...(term.startsWith('+') && term.length > 2
                            ? Array.from(
                                { length: Math.min(4, term.length - 2) },
                                (_, index) => ({
                                  countryCode: term.slice(0, index + 2),
                                  number: { contains: term.slice(index + 2) },
                                }),
                              )
                            : []),
                        ],
                      },
                    },
                  ],
                })),
              }
            : {}),
        },
        include: {
          phoneNumber: true,
          courierProfile: true,
          driverProfile: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
      .withPages({ page });

    const users = usersWithPagination.map((user) => new UserDto(user));

    return {
      items: users,
      ...metadata,
    };
  }

  async updateDetails(
    id: number,
    dto: UpdateUserDetailsDto,
    actor: UserRequestType,
    businessId: number,
  ): Promise<UserDto> {
    if (
      (!actor.isAdmin && !actor.isSuperAdmin) ||
      (!actor.isSuperAdmin && businessId !== actor.businessId)
    )
      throw new ForbiddenException('Admin access required');
    const allowed = ['firstName', 'lastName', 'email', 'phoneNumber'];
    if (Object.keys(dto).some((key) => !allowed.includes(key)))
      throw new BadRequestException(
        'Only account contact details can be updated',
      );
    for (const key of ['firstName', 'lastName', 'email'] as const) {
      if (dto[key] !== undefined && typeof dto[key] !== 'string')
        throw new BadRequestException('Invalid contact value');
    }
    if (
      dto.phoneNumber !== undefined &&
      dto.phoneNumber !== null &&
      (typeof dto.phoneNumber.countryCode !== 'string' ||
        typeof dto.phoneNumber.number !== 'string')
    )
      throw new BadRequestException('Invalid contact phone');
    const target = await this.findOne(id, undefined, { ...actor, businessId });
    if (target.isSuperAdmin && !actor.isSuperAdmin)
      throw new ForbiddenException('Superadmin account is protected');
    await this.accountUpdater.update(id, businessId, {
      firstName: dto.firstName,
      lastName: dto.lastName,
      email: dto.email,
      ...(dto.phoneNumber === null ? { clearPhone: true } : {}),
      ...(dto.phoneNumber
        ? {
            phoneNumber: dto.phoneNumber.number,
            phoneCountryCode: dto.phoneNumber.countryCode,
          }
        : {}),
    });
    await this.auditService.log({
      userId: actor.id,
      businessId,
      action: AuditAction.UPDATE,
      entityType: 'User',
      entityId: String(id),
      description: 'Updated account contact details',
      metadata: { updatedFields: Object.keys(dto) },
    });
    return this.findOne(
      id,
      { phoneNumber: true, driverProfile: true, courierProfile: true },
      { ...actor, businessId },
    );
  }

  async setBlocked(
    id: number,
    isBlocked: boolean,
    actor: UserRequestType,
    businessId: number,
  ): Promise<UserDto> {
    if (!actor.isAdmin && !actor.isSuperAdmin)
      throw new ForbiddenException({
        code: 'USER_ACCESS_FORBIDDEN',
        message: 'Admin access required',
      });
    if (!actor.isSuperAdmin && businessId !== actor.businessId)
      throw new ForbiddenException({
        code: 'USER_ACCESS_FORBIDDEN',
        message: 'Cannot access another business',
      });
    if (typeof isBlocked !== 'boolean')
      throw new BadRequestException('Invalid blocked status');
    const result = await this.prismaService.$transaction(async (tx) => {
      const where = { id, businessId, isDeleted: false };
      const target = await tx.user.findFirst({ where });
      if (!target) throw new NotFoundException('User not found');
      assertCanChangeUserAccess(actor, target);
      const changed = await tx.user.updateMany({
        where: { ...where, isSuperAdmin: false, isBlocked: !isBlocked },
        data: { isBlocked },
      });
      const user = await tx.user.findFirst({
        where,
        include: {
          phoneNumber: true,
          driverProfile: true,
          courierProfile: true,
        },
      });
      if (!user) throw new NotFoundException('User not found');
      assertCanChangeUserAccess(actor, user);
      return { user, changed: changed.count > 0 };
    });
    if (result.changed)
      await this.auditService.log({
        userId: actor.id,
        businessId,
        action: isBlocked ? AuditAction.BLOCK : AuditAction.UNBLOCK,
        entityType: 'User',
        entityId: String(id),
        description: isBlocked
          ? 'Blocked user account'
          : 'Unblocked user account',
        metadata: { isBlocked },
      });
    return new UserDto(result.user);
  }

  async update(
    id: number,
    attrs: Partial<UpdateUserDto>,
    currentUser?: UserRequestType,
  ): Promise<UserDto> {
    const protectedAttrs = attrs as Partial<UpdateUserDto> & {
      type?: UserType;
      isAdmin?: boolean;
      isSuperAdmin?: boolean;
    };
    if (
      protectedAttrs.type !== undefined ||
      protectedAttrs.isAdmin !== undefined ||
      protectedAttrs.isSuperAdmin !== undefined
    ) {
      throw new ForbiddenException(
        'Role and privilege flags cannot be changed through this endpoint',
      );
    }

    if (!currentUser)
      throw new ForbiddenException('Account update requires an actor');
    if (
      id !== currentUser.id &&
      !currentUser.isAdmin &&
      !currentUser.isSuperAdmin
    )
      throw new ForbiddenException('Account update is forbidden');
    const user = await this.findOne(id, undefined, currentUser);
    if (user.isSuperAdmin && !currentUser.isSuperAdmin)
      throw new ForbiddenException('Superadmin account is protected');
    const allowed = [
      'firstName',
      'lastName',
      'email',
      'password',
      'gender',
      'dateOfBirth',
    ];
    if (Object.keys(attrs).some((key) => !allowed.includes(key)))
      throw new BadRequestException('Unsupported account field');
    await this.accountUpdater.update(id, user.businessId, attrs);
    await this.auditService.logUserAction(
      currentUser,
      AuditAction.UPDATE,
      'User',
      String(id),
      'Updated account details',
      {
        updatedFields: Object.keys(attrs).filter((key) => key !== 'password'),
        credentialsChanged: attrs.password !== undefined,
      },
    );
    return this.findOne(
      id,
      { phoneNumber: true, driverProfile: true, courierProfile: true },
      currentUser,
    );
  }

  async updateRole(
    id: number,
    type: UserType,
    currentUser: UserRequestType,
  ): Promise<UserDto> {
    return this.changeStaffAccess(id, type, currentUser, false);
  }

  async pendingStaff(
    page: number,
    search: string | undefined,
    actor: UserRequestType,
    type?: 'driver' | 'courier' | 'manager' | 'customer',
    isBlocked?: boolean,
  ): Promise<Pagination<UserDto>> {
    if (!canApproveStaff(actor))
      throw new ForbiddenException('Only administrators can review staff');
    const where: Prisma.UserWhereInput = {
      businessId: actor.businessId,
      isDeleted: false,
      staffApprovalStatus: StaffApprovalStatus.Pending,
      isBlocked,
      type: type
        ? type === 'driver'
          ? UserType.InternationalDriver
          : type === 'courier'
            ? UserType.ParcelCourier
            : type === 'manager'
              ? UserType.Manager
              : UserType.Customer
        : { in: STAFF_APPLICATION_TYPES },
      ...(search?.trim()
        ? {
            OR: [
              { firstName: { contains: search.trim(), mode: 'insensitive' } },
              { lastName: { contains: search.trim(), mode: 'insensitive' } },
              { email: { contains: search.trim(), mode: 'insensitive' } },
              {
                phoneNumber: {
                  number: { contains: search.trim(), mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };
    const [items, totalCount] = await this.prismaService.$transaction([
      this.prismaService.user.findMany({
        where,
        include: { phoneNumber: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * 15,
        take: 15,
      }),
      this.prismaService.user.count({ where }),
    ]);
    const pageCount = Math.ceil(totalCount / 15);
    return {
      items: items.map((user) => new UserDto(user)),
      totalCount,
      currentPage: page,
      pageCount,
      isFirstPage: page === 1,
      isLastPage: page >= pageCount,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < pageCount ? page + 1 : null,
    };
  }

  async approveStaff(
    id: number,
    type: UserType,
    actor: UserRequestType,
    customerProfileId?: number,
  ) {
    if (!STAFF_APPLICATION_TYPES.includes(type))
      throw new BadRequestException(
        'Choose customer, driver, courier or manager',
      );
    if (customerProfileId !== undefined && type !== UserType.Customer)
      throw new BadRequestException(
        'Customer profile can only be linked when approving a customer',
      );
    if (!canApproveStaff(actor))
      throw new ForbiddenException(
        'Account approval requires an administrator',
      );
    if (id === actor.id)
      throw new ForbiddenException('You cannot approve your own account');
    const target = await this.prismaService.user.findFirst({
      where: { id, businessId: actor.businessId, isDeleted: false },
    });
    if (!target) throw new NotFoundException('Account not found');
    if (target.isBlocked)
      throw new ConflictException({
        code: 'STAFF_ACCOUNT_BLOCKED',
        message: 'Unblock this account before approving it',
      });
    if (
      target.isAdmin ||
      target.isSuperAdmin ||
      !STAFF_APPLICATION_TYPES.includes(target.type) ||
      (target.staffApprovalStatus !== StaffApprovalStatus.Pending &&
        target.type !== type)
    )
      throw new ConflictException('Account cannot be approved with this role');
    await this.accountUpdater.confirmEmailForApproval(target);
    return this.changeStaffAccess(id, type, actor, true, customerProfileId);
  }

  private async changeStaffAccess(
    id: number,
    type: UserType,
    actor: UserRequestType,
    approving: boolean,
    customerProfileId?: number,
  ): Promise<UserDto> {
    if (approving ? !canApproveStaff(actor) : !canManageStaff(actor))
      throw new ForbiddenException(
        'Account approval requires an administrator',
      );
    if (id === actor.id)
      throw new ForbiddenException('You cannot change your own role');
    if (!approving && !actor.isSuperAdmin && !STAFF_TYPES.includes(type)) {
      throw new ForbiddenException(
        'Staff management can only assign driver or courier roles',
      );
    }
    try {
      return await this.prismaService.$transaction(
        async (tx) => {
          const target = await tx.user.findFirst({
            where: { id, businessId: actor.businessId, isDeleted: false },
            include: {
              driverProfile: true,
              courierProfile: true,
              phoneNumber: true,
            },
          });
          if (!target) throw new NotFoundException('Account not found');
          if (approving && (target.isAdmin || target.isSuperAdmin))
            throw new ForbiddenException(
              'Privileged accounts cannot be approved here',
            );
          if (
            !actor.isSuperAdmin &&
            (target.isAdmin ||
              target.isSuperAdmin ||
              (target.type === UserType.Manager && !approving) ||
              target.type === UserType.Moderator)
          ) {
            throw new ForbiddenException(
              'Only a super admin can change a privileged account',
            );
          }
          if (target.isBlocked)
            throw new ConflictException({
              code: 'STAFF_ACCOUNT_BLOCKED',
              message:
                'Unblock the account before approving or changing its role',
            });
          const pending =
            target.staffApprovalStatus === StaffApprovalStatus.Pending;
          if (!approving && pending)
            throw new ConflictException('Approve this account first');
          if (
            approving &&
            (!STAFF_APPLICATION_TYPES.includes(target.type) ||
              (!pending && target.type !== type))
          ) {
            throw new ConflictException(
              'The account was already updated. Refresh and use Change type.',
            );
          }
          const approvedCustomerProfileId =
            approving && type === UserType.Customer
              ? await prepareApprovedCustomer(
                  tx,
                  target,
                  actor.businessId,
                  customerProfileId,
                )
              : undefined;
          if (
            [UserType.Customer, UserType.Member, UserType.Subscriber].includes(
              type as any,
            ) &&
            !target.customerProfileId &&
            !approvedCustomerProfileId
          ) {
            throw new BadRequestException(
              'A customer role requires a linked customer profile',
            );
          }
          // Even a repair must not deactivate a historical counterpart with unfinished work.
          const [journeys, collections] = await Promise.all([
            type !== UserType.InternationalDriver && target.driverProfile
              ? tx.journey.findMany({
                  where: {
                    businessId: actor.businessId,
                    isDeleted: false,
                    status: { not: 'Cancelled' },
                    closedAt: null,
                    driverProfiles: { some: { id: target.driverProfile.id } },
                  },
                  select: { id: true },
                })
              : [],
            type !== UserType.ParcelCourier && target.courierProfile
              ? tx.courierJourney.findMany({
                  where: {
                    businessId: actor.businessId,
                    isDeleted: false,
                    isCompleted: false,
                    courierProfiles: { some: { id: target.courierProfile.id } },
                  },
                  select: { id: true },
                })
              : [],
          ]);
          if (journeys.length || collections.length)
            throw new ConflictException({
              statusCode: 409,
              code: 'STAFF_HAS_UNFINISHED_WORK',
              message:
                'Спочатку завершіть або перепризначте роботу: ' +
                [
                  ...journeys.map(({ id }) => `поїздка #${id}`),
                  ...collections.map(({ id }) => `збір #${id}`),
                ].join(', '),
              journeyIds: journeys.map(({ id }) => id),
              courierJourneyIds: collections.map(({ id }) => id),
            });
          const alreadyConsistent =
            !pending &&
            target.type === type &&
            (type !== UserType.InternationalDriver ||
              (target.driverProfile && !target.driverProfile.isDeleted)) &&
            (type !== UserType.ParcelCourier ||
              (target.courierProfile && !target.courierProfile.isDeleted)) &&
            (type === UserType.InternationalDriver ||
              !target.driverProfile ||
              target.driverProfile.isDeleted) &&
            (type === UserType.ParcelCourier ||
              !target.courierProfile ||
              target.courierProfile.isDeleted);
          if (alreadyConsistent) {
            return new UserDto(
              await tx.user.findUniqueOrThrow({
                where: { id },
                include: {
                  phoneNumber: true,
                  driverProfile: true,
                  courierProfile: true,
                },
              }),
            );
          }
          if (type === UserType.InternationalDriver) {
            await tx.driverProfile.upsert({
              where: { userId: id },
              create: { userId: id },
              update: { isDeleted: false },
            });
          } else if (target.driverProfile) {
            await tx.driverProfile.update({
              where: { userId: id },
              data: { isDeleted: true },
            });
          }
          if (type === UserType.ParcelCourier) {
            await tx.courierProfile.upsert({
              where: { userId: id },
              create: { userId: id },
              update: { isDeleted: false },
            });
          } else if (target.courierProfile) {
            await tx.courierProfile.update({
              where: { userId: id },
              data: { isDeleted: true },
            });
          }
          const updated = await tx.user.update({
            where: { id },
            data: {
              type,
              staffApprovalStatus: StaffApprovalStatus.Approved,
              ...(approvedCustomerProfileId
                ? { customerProfileId: approvedCustomerProfileId }
                : {}),
              ...(pending ? { staffApprovedAt: new Date() } : {}),
            },
            include: {
              phoneNumber: true,
              driverProfile: true,
              courierProfile: true,
            },
          });
          await tx.auditLog.create({
            data: {
              userId: actor.id,
              businessId: actor.businessId,
              action: AuditAction.UPDATE,
              entityType: 'User',
              entityId: String(id),
              description: pending
                ? 'Approved staff account'
                : 'Changed staff role or repaired profile',
              metadata: {
                previousType: target.type,
                ...(approvedCustomerProfileId
                  ? { customerProfileId: approvedCustomerProfileId }
                  : {}),
                type,
                previousStatus: target.staffApprovalStatus,
                staffApprovalStatus: updated.staffApprovalStatus,
              },
            },
          });
          return new UserDto(updated);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        approving &&
        type === UserType.Customer &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'CUSTOMER_PROFILE_UNAVAILABLE',
          message: 'Customer profile changed or is already linked',
        });
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'Account or assignments changed. Refresh and try again.',
        );
      }
      throw error;
    }
  }

  async remove(id: number, actor: UserRequestType): Promise<void> {
    await this.findOne(id, undefined, actor);
    await this.prismaService.user.delete({
      where: {
        id,
      },
    });
  }
}
