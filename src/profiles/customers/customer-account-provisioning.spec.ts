import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { UserType } from '@prisma/client';
import {
  prepareCustomerAccount,
  linkCustomerAccount,
} from './customer-account-provisioning';
const actor = {
  id: 7,
  businessId: 3,
  isAdmin: true,
  isSuperAdmin: false,
  type: UserType.Manager,
} as any;
describe('customer account preparation and linking', () => {
  let deps: any;
  let profile: any;
  let candidate: any;
  let tx: any;
  let auth: any;
  beforeEach(() => {
    profile = {
      id: 301,
      businessId: 3,
      isActive: true,
      isDeleted: false,
      firstName: 'Тарас',
      lastName: 'Коваль',
      phoneId: 4,
      user: null,
    };
    candidate = {
      id: 21,
      businessId: 3,
      customerProfileId: null,
      email: 'test@example.com',
      type: UserType.Customer,
      isAdmin: false,
      isSuperAdmin: false,
      isBlocked: false,
      isDeleted: false,
    };
    tx = {
      $queryRaw: jest.fn(),
      customerProfile: {
        findFirst: jest.fn(async ({ where }) =>
          where.id === profile.id &&
          where.businessId === profile.businessId &&
          !profile.isDeleted
            ? profile
            : null,
        ),
        update: jest.fn(),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(candidate),
        create: jest.fn(async ({ data }) => ({ ...candidate, ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      authProfile: { create: jest.fn() },
    };
    auth = {
      createUser: jest
        .fn()
        .mockResolvedValue({
          data: { user: { id: 'new-identity' } },
          error: null,
        }),
      deleteUser: jest.fn().mockResolvedValue({ error: null }),
    };
    deps = {
      prisma: {
        customerProfile: tx.customerProfile,
        user: { findFirst: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (fn) => fn(tx)),
      },
      supabase: { client: { auth: { admin: auth } } },
      audit: { log: jest.fn() },
    };
  });
  it('creates and links an unconfirmed account without a password, email or customer-contact changes', async () => {
    const result = await prepareCustomerAccount(
      deps,
      301,
      'TEST@EXAMPLE.COM',
      actor,
      3,
    );
    expect(auth.createUser).toHaveBeenCalledWith({
      email: 'test@example.com',
      email_confirm: false,
    });
    expect(result.customerProfileId).toBe(301);
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          phoneId: 4,
          firstName: profile.firstName,
          type: 'Customer',
          customerProfileId: 301,
        }),
      }),
    );
    expect(tx.authProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastSignIn: null }),
      }),
    );
    expect(tx.customerProfile.update).not.toHaveBeenCalled();
    expect(deps.audit.log).toHaveBeenCalledTimes(1);
  });
  it('returns an existing matching account on a retry without creating or auditing again', async () => {
    profile.user = { ...candidate, customerProfileId: 301 };
    expect(
      (await prepareCustomerAccount(deps, 301, candidate.email, actor, 3)).id,
    ).toBe(21);
    expect(auth.createUser).not.toHaveBeenCalled();
    expect(deps.audit.log).not.toHaveBeenCalled();
  });
  it('cleans up only the newly created identity when persistence fails', async () => {
    tx.authProfile.create.mockRejectedValue(
      new Error('fixture database failure'),
    );
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 3),
    ).rejects.toThrow('fixture database failure');
    expect(auth.deleteUser).toHaveBeenCalledWith('new-identity');
    expect(deps.audit.log).not.toHaveBeenCalled();
  });
  it('reports cleanup failure as a reconciliation conflict', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    tx.authProfile.create.mockRejectedValue(new Error('database failure'));
    auth.deleteUser.mockResolvedValue({ error: { message: 'failure' } });
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 3),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'ACCOUNT_RECONCILIATION_REQUIRED',
      }),
    });
    jest.restoreAllMocks();
  });
  it('rejects duplicate emails without attaching an identity by email', async () => {
    deps.prisma.user.findFirst.mockResolvedValue(candidate);
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 3),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(auth.createUser).not.toHaveBeenCalled();
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });
  it('rejects inactive/deleted customers and non-admin or cross-business actors', async () => {
    await expect(
      prepareCustomerAccount(
        deps,
        301,
        candidate.email,
        { ...actor, isAdmin: false },
        3,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 4),
    ).rejects.toBeInstanceOf(ForbiddenException);
    profile.isActive = false;
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 3),
    ).rejects.toBeInstanceOf(ConflictException);
    profile.isActive = true;
    profile.isDeleted = true;
    await expect(
      prepareCustomerAccount(deps, 301, candidate.email, actor, 3),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(auth.createUser).not.toHaveBeenCalled();
  });
  it('supports superadmins preparing accounts in the selected business', async () => {
    profile.businessId = 4;
    await prepareCustomerAccount(
      deps,
      301,
      candidate.email,
      { ...actor, isSuperAdmin: true },
      4,
    );
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ businessId: 4 }),
      }),
    );
  });
  it('explicitly links a selected eligible user without changing credentials or contact details', async () => {
    expect(
      (await linkCustomerAccount(deps, 301, 21, actor, 3)).customerProfileId,
    ).toBe(301);
    expect(tx.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 21,
          businessId: 3,
          isBlocked: false,
          isAdmin: false,
          isSuperAdmin: false,
          type: 'Customer',
          authProfiles: { some: { provider: 'Supabase' } },
        }),
      }),
    );
    expect(tx.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { customerProfileId: 301 } }),
    );
    expect(auth.createUser).not.toHaveBeenCalled();
    expect(tx.customerProfile.update).not.toHaveBeenCalled();
  });
  it('rejects changed selection eligibility, conflicting links, and races', async () => {
    candidate.customerProfileId = 999;
    await expect(
      linkCustomerAccount(deps, 301, 21, actor, 3),
    ).rejects.toBeInstanceOf(ConflictException);
    candidate.customerProfileId = null;
    tx.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      linkCustomerAccount(deps, 301, 21, actor, 3),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(deps.audit.log).not.toHaveBeenCalled();
  });
});
