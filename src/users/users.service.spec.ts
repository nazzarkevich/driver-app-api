import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuditAction, UserType } from '@prisma/client';
import { UsersService } from './users.service';
import { UserRequestType } from './decorators/current-user.decorator';
import { assertCanChangeUserAccess } from './user-access';
import { assertAccountAccess } from './staff-access';
import prismaWithPagination from '../prisma/prisma-client';

jest.mock('../prisma/prisma-client', () => ({
  __esModule: true,
  default: { user: { paginate: jest.fn() } },
}));
const actor = {
  id: 7,
  businessId: 3,
  isAdmin: true,
  isSuperAdmin: false,
  type: UserType.Manager,
} as UserRequestType;
const original = {
  id: 21,
  businessId: 3,
  isDeleted: false,
  isBlocked: false,
  isAdmin: true,
  isSuperAdmin: false,
  type: UserType.Manager,
  staffApprovalStatus: 'Approved',
};

describe('UsersService registry and access', () => {
  let service: UsersService;
  let target: any;
  let tx: any;
  let audit: any;
  beforeEach(() => {
    jest.clearAllMocks();
    target = { ...original };
    tx = {
      user: {
        findFirst: jest.fn(async ({ where }) =>
          target &&
          target.id === where.id &&
          target.businessId === where.businessId &&
          !target.isDeleted
            ? { ...target }
            : null,
        ),
        updateMany: jest.fn(async ({ where, data }) => {
          if (target.isBlocked !== where.isBlocked || target.isSuperAdmin)
            return { count: 0 };
          Object.assign(target, data);
          return { count: 1 };
        }),
      },
    };
    audit = { log: jest.fn() };
    service = new UsersService(
      { $transaction: async (fn) => fn(tx) } as any,
      audit,
      {} as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
  });
  it('blocks an admin peer, audits the selected business, and treats retries as no-ops', async () => {
    expect((await service.setBlocked(21, true, actor, 3)).isBlocked).toBe(true);
    await service.setBlocked(21, true, actor, 3);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: 3,
        userId: 7,
        entityType: 'User',
        action: AuditAction.BLOCK,
      }),
    );
    expect((await service.setBlocked(21, false, actor, 3)).isBlocked).toBe(
      false,
    );
    expect(audit.log).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: AuditAction.UNBLOCK }),
    );
  });
  it.each([true, false])(
    'protects own and superadmin accounts for state %s',
    async (blocked) => {
      target.id = actor.id;
      await expect(
        service.setBlocked(7, blocked, actor, 3),
      ).rejects.toBeInstanceOf(ForbiddenException);
      target.id = 21;
      target.isSuperAdmin = true;
      await expect(
        service.setBlocked(21, blocked, actor, 3),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.user.updateMany).not.toHaveBeenCalled();
    },
  );
  it('rejects non-admin writes, cross-business access, deleted and missing targets', async () => {
    await expect(
      service.setBlocked(21, true, { ...actor, isAdmin: false }, 3),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.setBlocked(21, true, actor, 4)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    target.businessId = 4;
    await expect(service.setBlocked(21, true, actor, 3)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    target.businessId = 3;
    target.isDeleted = true;
    await expect(service.setBlocked(21, true, actor, 3)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(audit.log).not.toHaveBeenCalled();
  });
  it('lets superadmins write in the selected business', async () => {
    target.businessId = 4;
    await service.setBlocked(21, true, { ...actor, isSuperAdmin: true }, 4);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: 4 }),
    );
  });
  it('unblocking preserves approval restrictions and blocked accounts fail authentication checks', async () => {
    await service.setBlocked(21, true, actor, 3);
    expect(() => assertAccountAccess(target)).toThrow();
    target.staffApprovalStatus = 'Pending';
    await service.setBlocked(21, false, actor, 3);
    expect(target.staffApprovalStatus).toBe('Pending');
    expect(() => assertAccountAccess(target)).toThrow(ForbiddenException);
    target.staffApprovalStatus = 'Approved';
    expect(() => assertAccountAccess(target)).not.toThrow();
  });
  it('applies scoped search, filters, stable ordering and pagination before returning records', async () => {
    const withPages = jest
      .fn()
      .mockResolvedValue([[original], { totalCount: 1, currentPage: 2 }]);
    const paginate = prismaWithPagination.user.paginate as jest.Mock;
    paginate.mockReturnValue({ withPages });
    const result = await service.findAll({
      page: 2,
      currentUser: actor,
      search: 'Taras Koval',
      type: UserType.Manager,
      isBlocked: false,
    });
    expect(withPages).toHaveBeenCalledWith({ page: 2 });
    const args = paginate.mock.calls[0][0];
    expect(args.where).toMatchObject({
      businessId: 3,
      isDeleted: false,
      type: UserType.Manager,
      isBlocked: false,
    });
    expect(args.where.AND).toHaveLength(2);
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(args.include.phoneNumber).toBe(true);
    expect(result.totalCount).toBe(1);
  });
  it('shares protected-account rules with carrier blocking', () => {
    expect(() =>
      assertCanChangeUserAccess(actor, { id: actor.id, isSuperAdmin: false }),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertCanChangeUserAccess(actor, { id: 21, isSuperAdmin: true }),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertCanChangeUserAccess(actor, { id: 21, isSuperAdmin: false }),
    ).not.toThrow();
  });
  it('searches formatted international phones without requiring their stored formatting', async () => {
    (prismaWithPagination.user.paginate as jest.Mock).mockReturnValue({
      withPages: jest.fn().mockResolvedValue([[], {}]),
    });
    await service.findAll({
      page: 1,
      currentUser: actor,
      search: '+380 (67) 123-45-67',
    });
    const args = (prismaWithPagination.user.paginate as jest.Mock).mock
      .calls[0][0];
    expect(args.where.AND).toHaveLength(1);
    const phone = args.where.AND[0].OR.find(
      (condition) => condition.phoneNumber,
    ).phoneNumber.OR;
    expect(phone).toContainEqual({
      countryCode: '+380',
      number: { contains: '671234567' },
    });
    expect(
      phone.every((condition) => condition.number.contains.length > 0),
    ).toBe(true);
  });
});

describe('admin account details and linkable-account permissions', () => {
  beforeEach(() => jest.clearAllMocks());
  it('rejects non-admins, cross-business writes and protected superadmin edits', async () => {
    const updater = { update: jest.fn() };
    const service = new UsersService(
      {} as any,
      { log: jest.fn() } as any,
      updater as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ ...original, isSuperAdmin: true } as any);
    await expect(
      service.updateDetails(
        21,
        { firstName: 'New' },
        { ...actor, isAdmin: false },
        3,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateDetails(21, { firstName: 'New' }, actor, 4),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateDetails(21, { firstName: 'New' }, actor, 3),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(updater.update).not.toHaveBeenCalled();
  });
  it('supports selected-business editing and explicit phone removal without changing relationship fields', async () => {
    const updater = { update: jest.fn() };
    const audit = { log: jest.fn() };
    const service = new UsersService(
      {} as any,
      audit as any,
      updater as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ ...original, businessId: 4 } as any);
    await service.updateDetails(
      21,
      { email: 'new@example.com', phoneNumber: null },
      { ...actor, isSuperAdmin: true },
      4,
    );
    expect(updater.update).toHaveBeenCalledWith(
      21,
      4,
      expect.objectContaining({ email: 'new@example.com', clearPhone: true }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: 4 }),
    );
    await expect(
      service.updateDetails(21, { customerProfileId: 999 } as any, actor, 3),
    ).rejects.toThrow();
  });
  it('selects only unlinked non-privileged Customer users with a login identity', async () => {
    const paginate = prismaWithPagination.user.paginate as jest.Mock;
    paginate.mockReturnValue({
      withPages: jest.fn().mockResolvedValue([[], {}]),
    });
    const service = new UsersService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    await service.findAll({
      page: 1,
      currentUser: actor,
      linkableCustomer: true,
    });
    expect(paginate.mock.calls[0][0].where).toMatchObject({
      businessId: 3,
      customerProfileId: null,
      isBlocked: false,
      isAdmin: false,
      isSuperAdmin: false,
      isDeleted: false,
      type: 'Customer',
      authProfiles: { some: { provider: 'Supabase' } },
    });
  });
});
