import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UserType, StaffApprovalStatus } from '@prisma/client';
import { AuthService } from './auth/auth.service';
import { RegisterStaffDto } from './dtos/register-staff.dto';
import { UsersService } from './users.service';
import { assertAccountAccess } from './staff-access';
import {
  Permission,
  ROLE_PERMISSIONS,
  ADMIN_EXTRA_PERMISSIONS,
} from '../permissions/permissions';
const admin = {
  id: 1,
  businessId: 3,
  isAdmin: true,
  isSuperAdmin: false,
  type: UserType.Manager,
} as any;
const input = {
  firstName: ' Іван ',
  lastName: ' Коваль ',
  email: 'IVAN@EXAMPLE.COM',
  password: 'Password1!',
  type: UserType.Manager,
  countryCode: '+380',
  phoneNumber: '0931234567',
  app: 'admin',
};
function registration() {
  const signup = jest.fn().mockResolvedValue({
    data: {
      user: { id: 'supabase-1', identities: [{}] },
      session: { access_token: 'must-not-return' },
    },
    error: null,
  });
  const tx = {
    phone: { upsert: jest.fn().mockResolvedValue({ id: 8 }) },
    user: { create: jest.fn().mockResolvedValue({ id: 7 }) },
    authProfile: { create: jest.fn() },
  };
  const prisma = {
    user: { findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((fn) => fn(tx)),
    authProfile: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const remove = jest.fn().mockResolvedValue({});
  const service = new AuthService(
    prisma as any,
    {
      createAuthClient: () => ({ auth: { signUp: signup } }),
      client: { auth: { admin: { deleteUser: remove, createUser: signup } } },
    } as any,
    {} as any,
    { getDefaultBusinessId: jest.fn().mockResolvedValue(3) } as any,
    {} as any,
  );
  return { service, signup, tx, prisma, remove };
}
describe('staff registration', () => {
  it('creates a confirmed identity without a verification email or redirect setting', async () => {
    const { service, signup } = registration();
    const result = await service.registerStaff(
      plainToInstance(RegisterStaffDto, input),
    );
    expect(result).toEqual({
      staffApprovalStatus: 'Pending',
      message: expect.any(String),
    });
    expect(signup).toHaveBeenCalledWith({
      email: 'ivan@example.com',
      password: 'Password1!',
      email_confirm: true,
      user_metadata: { firstName: 'Іван', lastName: 'Коваль' },
    });
  });

  it.each([
    UserType.InternationalDriver,
    UserType.ParcelCourier,
    UserType.Manager,
    UserType.Customer,
  ])(
    'web registration requesting %s defaults to a pending customer',
    async (type) => {
      const { service, signup, tx } = registration();
      const dto = plainToInstance(RegisterStaffDto, { ...input, type });
      expect(await validate(dto)).toEqual([]);
      expect(await service.registerStaff(dto)).toEqual({
        staffApprovalStatus: 'Pending',
        message: expect.any(String),
      });
      expect(tx.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'ivan@example.com',
          businessId: 3,
          type: UserType.Customer,
          staffApprovalStatus: 'Pending',
          phoneId: 8,
        }),
      });
      const data = tx.user.create.mock.calls[0][0].data;
      expect(data.isAdmin).toBe(false);
      expect(data.isSuperAdmin).toBe(false);
      expect(signup.mock.calls[0][0].email_confirm).toBe(true);
      expect(tx.phone.upsert.mock.calls[0][0].create.number).toBe('931234567');
    },
  );
  it('keeps existing tablet request fields compatible with admin-only approval', async () => {
    const { service, signup } = registration();
    await service.registerStaff(
      plainToInstance(RegisterStaffDto, { ...input, app: undefined }),
    );
    expect(signup.mock.calls[0][0].email_confirm).toBe(true);
  });
  it.each([
    { type: UserType.Moderator },
    { password: 'weak' },
    { firstName: ' ' },
    { phoneNumber: '000000000' },
  ])('rejects unsupported registration data %j', async (changes) => {
    const dto = plainToInstance(RegisterStaffDto, { ...input, ...changes });
    if ('phoneNumber' in changes) {
      const { service, signup } = registration();
      await expect(service.registerStaff(dto)).rejects.toMatchObject({
        status: 400,
      });
      expect(signup).not.toHaveBeenCalled();
    } else expect((await validate(dto)).length).toBeGreaterThan(0);
  });
  it('rejects duplicates before creating another auth account', async () => {
    const { service, signup, prisma } = registration();
    prisma.user.findFirst.mockResolvedValue({ id: 7 });
    await expect(
      service.registerStaff(plainToInstance(RegisterStaffDto, input)),
    ).rejects.toMatchObject({ status: 409 });
    expect(signup).not.toHaveBeenCalled();
  });
  it('cleans up an auth account if persistence fails', async () => {
    const { service, prisma, remove } = registration();
    prisma.$transaction.mockRejectedValue(new Error('failed'));
    await expect(
      service.registerStaff(plainToInstance(RegisterStaffDto, input)),
    ).rejects.toThrow('failed');
    expect(remove).toHaveBeenCalledWith('supabase-1');
  });
});
function approvals(initialType: UserType = UserType.Manager) {
  const target: any = {
    id: 7,
    businessId: 3,
    type: initialType,
    isAdmin: false,
    isSuperAdmin: false,
    isBlocked: false,
    isDeleted: false,
    staffApprovalStatus: StaffApprovalStatus.Pending,
    driverProfile: null,
    courierProfile: null,
    customerProfileId: null,
    phoneNumber: { countryCode: '+380', number: '931234567' },
  };
  const tx: any = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    phone: { upsert: jest.fn().mockResolvedValue({ id: 8 }) },
    customerProfile: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue({ id: 51, user: null }),
      create: jest.fn().mockResolvedValue({ id: 51 }),
    },
    user: {
      findFirst: jest.fn(async ({ where }) =>
        where.businessId === target.businessId && !target.isDeleted
          ? target
          : null,
      ),
      update: jest.fn(async ({ data }) => Object.assign(target, data)),
      findUniqueOrThrow: jest.fn(async () => target),
    },
    driverProfile: {
      upsert: jest.fn(async () => {
        target.driverProfile = { id: 31, isDeleted: false };
        return target.driverProfile;
      }),
    },
    courierProfile: {
      upsert: jest.fn(async () => {
        target.courierProfile = { id: 41, isDeleted: false };
        return target.courierProfile;
      }),
    },
    journey: { findMany: jest.fn().mockResolvedValue([]) },
    courierJourney: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn() },
  };
  const prisma: any = {
    user: tx.user,
    $transaction: jest.fn(async (fn) => fn(tx)),
  };
  const updater = {
    confirmEmailForApproval: jest.fn().mockResolvedValue(undefined),
  };
  const service = new UsersService(
    prisma,
    {} as any,
    updater as any,
    {} as any,
  );
  return { target, tx, prisma, service, updater };
}
describe('administrator approval', () => {
  it('uses a separate admin-only permission without changing carrier role-update permissions', () => {
    expect(ADMIN_EXTRA_PERMISSIONS).toContain(Permission.USER_APPROVE);
    expect(ROLE_PERMISSIONS[UserType.Manager]).not.toContain(
      Permission.USER_APPROVE,
    );
    expect(ROLE_PERMISSIONS[UserType.Manager]).toContain(
      Permission.USER_ROLE_UPDATE,
    );
  });
  it.each([
    UserType.Customer,
    UserType.InternationalDriver,
    UserType.ParcelCourier,
    UserType.Manager,
  ])('approves a manager application as %s', async (type) => {
    const { service, tx, target } = approvals();
    await service.approveStaff(7, type, admin);
    expect(target.staffApprovalStatus).toBe('Approved');
    expect(target.type).toBe(type);
    expect(target.isAdmin).toBe(false);
    expect(tx.driverProfile.upsert).toHaveBeenCalledTimes(
      type === UserType.InternationalDriver ? 1 : 0,
    );
    expect(tx.courierProfile.upsert).toHaveBeenCalledTimes(
      type === UserType.ParcelCourier ? 1 : 0,
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 1,
        businessId: 3,
        entityId: '7',
      }),
    });
    expect(() => assertAccountAccess(target)).not.toThrow();
  });
  it('denies ordinary managers before writing or listing applications', async () => {
    const { service, prisma } = approvals();
    const manager = { ...admin, isAdmin: false };
    await expect(
      service.approveStaff(7, UserType.Manager, manager),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.pendingStaff(1, undefined, manager),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('does not approve blocked accounts or different businesses', async () => {
    const { service, target } = approvals();
    target.isBlocked = true;
    await expect(
      service.approveStaff(7, UserType.Manager, admin),
    ).rejects.toMatchObject({ status: 409 });
    target.isBlocked = false;
    target.businessId = 4;
    await expect(
      service.approveStaff(7, UserType.Manager, admin),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('repeating the same approval is idempotent; approving again cannot change the role', async () => {
    const { service, tx } = approvals();
    await service.approveStaff(7, UserType.Manager, admin);
    await service.approveStaff(7, UserType.Manager, admin);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    await expect(
      service.approveStaff(7, UserType.InternationalDriver, admin),
    ).rejects.toMatchObject({ status: 409 });
  });
  it('does not expose manager promotion through the existing carrier role-change operation', async () => {
    const { service } = approvals(UserType.InternationalDriver);
    await expect(
      service.updateRole(7, UserType.Manager, admin),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('customer approval profile safety', () => {
  it('creates a customer profile inside approval and is idempotent', async () => {
    const { service, tx, target } = approvals(UserType.Customer);
    await service.approveStaff(7, UserType.Customer, admin);
    expect(target.customerProfileId).toBe(51);
    expect(target.staffApprovalStatus).toBe('Approved');
    expect(tx.customerProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ businessId: 3, phoneId: 8 }),
    });
    await service.approveStaff(7, UserType.Customer, admin);
    expect(tx.customerProfile.create).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
  it('requires explicit administrator selection for an existing phone match', async () => {
    const { service, tx, target } = approvals(UserType.Customer);
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 51 }]);
    await expect(
      service.approveStaff(7, UserType.Customer, admin),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_PROFILE_REVIEW_REQUIRED',
      }),
    });
    expect(target.staffApprovalStatus).toBe('Pending');
    expect(tx.user.update).not.toHaveBeenCalled();
    await service.approveStaff(7, UserType.Customer, admin, 51);
    expect(tx.customerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 51, businessId: 3, isDeleted: false, isActive: true },
      }),
    );
    expect(target.customerProfileId).toBe(51);
    expect(tx.customerProfile.create).not.toHaveBeenCalled();
  });
  it('rejects a linked, inactive, missing or foreign customer profile', async () => {
    const { service, tx } = approvals(UserType.Customer);
    tx.customerProfile.findFirst.mockResolvedValue({
      id: 51,
      user: { id: 99 },
    });
    await expect(
      service.approveStaff(7, UserType.Customer, admin, 51),
    ).rejects.toMatchObject({ status: 409 });
    tx.customerProfile.findFirst.mockResolvedValue(null);
    await expect(
      service.approveStaff(7, UserType.Customer, admin, 51),
    ).rejects.toMatchObject({ status: 409 });
    expect(tx.user.update).not.toHaveBeenCalled();
  });
  it('never accepts customer profile links for a staff role', async () => {
    const { service, prisma } = approvals(UserType.Customer);
    await expect(
      service.approveStaff(7, UserType.Manager, admin, 51),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('approval identity confirmation', () => {
  it('confirms older applicants before their persisted approval', async () => {
    const { service, updater, tx, target } = approvals();
    await service.approveStaff(7, UserType.Manager, admin);
    expect(updater.confirmEmailForApproval).toHaveBeenCalledWith(target);
    expect(
      updater.confirmEmailForApproval.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.user.update.mock.invocationCallOrder[0]);
  });
  it('keeps applications pending when identity confirmation fails', async () => {
    const { service, updater, prisma, target } = approvals();
    updater.confirmEmailForApproval.mockRejectedValue(new Error('unavailable'));
    await expect(
      service.approveStaff(7, UserType.Manager, admin),
    ).rejects.toThrow('unavailable');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(target.staffApprovalStatus).toBe('Pending');
  });
});
