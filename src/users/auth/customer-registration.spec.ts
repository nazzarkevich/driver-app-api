import { Prisma } from '@prisma/client';
import {
  registerCustomerAccount,
  registerVerifiedCustomer,
} from './customer-registration';
import { AuthService } from './auth.service';

const queryText = (query: any) =>
  (Array.isArray(query) ? query : query.strings).join('');

const phone = { countryCode: '+380', number: '671234567' };
const dto = { phone: '067 123 45 67', countryCode: '+380' };
const account = {
  id: 21,
  businessId: 3,
  type: 'Customer',
  isBlocked: false,
  isDeleted: false,
  isAdmin: false,
  isSuperAdmin: false,
  customerProfileId: 301,
  firstName: 'Олена',
  lastName: 'Коваль',
  email: 'login@example.com',
  phoneNumber: phone,
};
describe('verified customer self-registration', () => {
  let tx: any;
  let prisma: any;
  let supabase: any;
  let identity: any;
  let profile: any;
  beforeEach(() => {
    identity = {
      id: 'identity',
      email: 'LOGIN@example.com',
      email_confirmed_at: '2026-12-01T00:00:00Z',
      phone: '380671234567',
      phone_confirmed_at: '2026-12-01T00:00:00Z',
    };
    profile = {
      id: 301,
      businessId: 3,
      firstName: 'Олена',
      lastName: 'Коваль',
      email: null,
      phoneId: 4,
      user: null,
      isActive: true,
      isDeleted: false,
      phoneNumber: { countryCode: '+38', number: '0671234567' },
    };
    tx = {
      business: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      authProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      customerProfile: {
        findFirst: jest.fn(async () => profile),
        create: jest.fn(async ({ data }) => ({ id: 302, ...data })),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      phone: { upsert: jest.fn().mockResolvedValue({ id: 5 }) },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => ({
          ...account,
          ...data,
          phoneNumber: phone,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $queryRaw: jest.fn(async (sql) =>
        queryText(sql).includes('advisory') ? [{ lock: '' }] : [{ id: 301 }],
      ),
    };
    prisma = { $transaction: jest.fn(async (fn) => fn(tx)) };
    supabase = {
      client: {
        auth: {
          admin: {
            getUserById: jest.fn(async () => ({ data: { user: identity } })),
          },
        },
      },
    };
  });
  const register = () =>
    registerVerifiedCustomer(prisma, supabase, dto, 'identity', 3);
  it.each([null, 'shipping@example.com'])(
    'reuses a customer regardless of shipping email (%s) without changing contacts',
    async (shippingEmail) => {
      profile.email = shippingEmail;
      const result = await register();
      expect(result.user.customerProfileId).toBe(301);
      expect(result.user.email).toBe('login@example.com');
      expect(tx.customerProfile.create).not.toHaveBeenCalled();
      expect(tx.customerProfile.update).not.toHaveBeenCalled();
      expect(profile.email).toBe(shippingEmail);
      expect(profile.phoneNumber).toEqual({
        countryCode: '+38',
        number: '0671234567',
      });
      expect(tx.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            customerProfileId: 301,
            phoneId: 5,
            firstName: 'Олена',
          }),
        }),
      );
      expect(tx.authProfile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: '+380671234567',
            email: 'login@example.com',
            providerId: 'identity',
          }),
        }),
      );
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    },
  );
  it('creates a profile only when no phone match exists and does not add a shipping email', async () => {
    tx.$queryRaw.mockImplementation(async (sql) =>
      queryText(sql).includes('advisory') ? [] : [],
    );
    const result = await register();
    expect(result.user.customerProfileId).toBe(302);
    const data = tx.customerProfile.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ businessId: 3, phoneId: 5 });
    expect(data).not.toHaveProperty('email');
    expect(tx.phone.upsert).toHaveBeenCalledWith({
      where: { countryCode_number: phone },
      create: phone,
      update: {},
    });
  });
  it.each(['phone', 'phone_confirmed_at', 'email', 'email_confirmed_at'])(
    'requires authoritative verified contacts: %s',
    async (field) => {
      delete identity[field];
      await expect(register()).rejects.toThrow();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects another phone and ignores user-editable metadata as proof of ownership', async () => {
    identity.phone = '380501234567';
    identity.user_metadata = {
      phone: '+380671234567',
      phone_confirmed_at: '2026-12-01',
    };
    await expect(register()).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CUSTOMER_PHONE_MISMATCH' }),
    });
    expect(tx.user.create).not.toHaveBeenCalled();
  });
  it('rejects forged login email without comparing any customer-profile email', async () => {
    await expect(
      registerVerifiedCustomer(
        prisma,
        supabase,
        { ...dto, email: 'someone-else@example.com' },
        'identity',
        3,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_LOGIN_EMAIL_MISMATCH',
      }),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('returns the same linked account for retries and admin-prepared identities without creating anything', async () => {
    tx.authProfile.findUnique.mockResolvedValue({ user: account });
    expect((await register()).user.id).toBe(21);
    expect((await register()).user.customerProfileId).toBe(301);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.authProfile.create).not.toHaveBeenCalled();
    expect(tx.phone.upsert).not.toHaveBeenCalled();
  });
  it('does not claim a profile linked to a different identity or merge accounts by email', async () => {
    profile.user = account;
    await expect(register()).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_ACCOUNT_ALREADY_LINKED',
      }),
    });
    profile.user = null;
    tx.user.findFirst.mockResolvedValue({ id: 99 });
    await expect(register()).rejects.toThrow();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });
  it.each([{ isActive: false }, { isDeleted: true }])(
    'does not resurrect unavailable profiles: %j',
    async (changes) => {
      Object.assign(profile, changes);
      await expect(register()).rejects.toThrow();
      expect(tx.customerProfile.create).not.toHaveBeenCalled();
      expect(tx.user.create).not.toHaveBeenCalled();
    },
  );
  it('refuses multiple normalized matches rather than choosing a profile', async () => {
    tx.$queryRaw.mockImplementation(async (sql) =>
      queryText(sql).includes('advisory') ? [] : [{ id: 301 }, { id: 302 }],
    );
    await expect(register()).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_REGISTRATION_UNAVAILABLE',
      }),
    });
    expect(tx.phone.upsert).not.toHaveBeenCalled();
  });
  it.each([
    { isBlocked: true },
    { isDeleted: true },
    { businessId: 4 },
    { isAdmin: true },
    { type: 'Manager' },
  ])(
    'rejects unavailable or inappropriate existing accounts: %j',
    async (changes) => {
      tx.authProfile.findUnique.mockResolvedValue({
        user: { ...account, ...changes },
      });
      await expect(register()).rejects.toThrow();
      expect(tx.user.create).not.toHaveBeenCalled();
    },
  );
  it('attaches an existing unlinked Customer user without replacing contacts or credentials', async () => {
    tx.authProfile.findUnique.mockResolvedValue({
      user: { ...account, customerProfileId: null },
    });
    expect((await register()).user.customerProfileId).toBe(301);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { customerProfileId: 301 } }),
    );
  });
  it.each(['P2034', 'P2002'])(
    'retries concurrency conflicts (%s) and reuses the winning account',
    async (code) => {
      prisma.$transaction.mockRejectedValueOnce({ code });
      tx.authProfile.findUnique.mockResolvedValue({ user: account });
      expect((await register()).user.id).toBe(21);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(tx.user.create).not.toHaveBeenCalled();
    },
  );
  it('bounds retries and translates unique conflicts without exposing database errors', async () => {
    prisma.$transaction.mockRejectedValue({
      code: 'P2002',
      private: 'fixture',
    });
    await expect(register()).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_REGISTRATION_UNAVAILABLE',
      }),
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });
  it('uses server-selected business scope through AuthService', async () => {
    const business = { getDefaultBusinessId: jest.fn().mockResolvedValue(3) };
    const service = new AuthService(
      prisma,
      supabase,
      {} as any,
      business as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    expect(
      (await service.registerCustomer(dto, 'identity')).user.customerProfileId,
    ).toBe(301);
    expect(business.getDefaultBusinessId).toHaveBeenCalledTimes(1);
    expect(tx.business.findUnique).toHaveBeenCalledWith({
      where: { id: 3 },
      select: { isActive: true },
    });
  });
  describe('phone portal registration', () => {
    const mobile = {
      countryCode: '+380' as const,
      number: '671234567',
      e164: '+380671234567',
    };
    const challengeCreatedAt = new Date();
    const registerPhone = (lookupOnly: boolean) =>
      registerCustomerAccount(
        prisma,
        { firstName: 'Олена', lastName: 'Коваль' },
        'identity',
        3,
        mobile,
        null,
        { challengeCreatedAt, lookupOnly },
      );

    beforeEach(() => {
      tx.parcel = { findFirst: jest.fn().mockResolvedValue(null) };
      tx.customerPhoneLinkApproval = {
        findFirst: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      };
      tx.auditLog = { create: jest.fn() };
    });

    it('prompts for names before creating a new phone-only account', async () => {
      tx.$queryRaw.mockResolvedValue([]);
      await expect(registerPhone(true)).resolves.toBeNull();
      expect(tx.user.create).not.toHaveBeenCalled();
      await expect(registerPhone(false)).resolves.toMatchObject({
        email: null,
        firstName: 'Олена',
        lastName: 'Коваль',
        customerProfileId: 302,
      });
      expect(tx.user.findFirst).not.toHaveBeenCalled();
    });

    it('stores a normalized contact email on both application records while preserving phone authentication', async () => {
      tx.$queryRaw.mockResolvedValue([]);
      const contactEmail = 'contact@example.com';

      await registerCustomerAccount(
        prisma,
        { ...dto, contactEmail: ' Contact@Example.com ' },
        'identity',
        3,
        mobile,
        null,
        { challengeCreatedAt, lookupOnly: false },
      );

      expect(tx.customerProfile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ email: contactEmail }),
      });
      expect(tx.user.create.mock.calls[0][0].data.email).toBe(contactEmail);
      expect(tx.authProfile.create.mock.calls[0][0].data.email).toBeNull();
    });

    it('saves the submitted email on both records when reusing an unlinked shipping profile', async () => {
      profile.email = 'old-shipping@example.com';
      const result = await registerCustomerAccount(
        prisma,
        {
          firstName: 'Олена',
          lastName: 'Коваль',
          contactEmail: 'new@example.com',
        },
        'identity',
        3,
        mobile,
        null,
        { challengeCreatedAt, lookupOnly: false },
      );
      expect(result.email).toBe('new@example.com');
      expect(tx.customerProfile.updateMany).toHaveBeenCalledWith({
        where: { id: 301, businessId: 3 },
        data: { email: 'new@example.com' },
      });
      expect(tx.authProfile.create.mock.calls[0][0].data.email).toBeNull();
    });

    it('saves the contact email when attaching an existing unlinked user', async () => {
      tx.authProfile.findUnique.mockResolvedValue({
        user: { ...account, email: null, customerProfileId: null },
      });
      const result = await registerCustomerAccount(
        prisma,
        { contactEmail: 'contact@example.com' },
        'identity',
        3,
        mobile,
        null,
        { challengeCreatedAt, lookupOnly: false },
      );
      expect(result.email).toBe('contact@example.com');
      expect(tx.user.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { customerProfileId: 301, email: 'contact@example.com' },
        }),
      );
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(tx.authProfile.create).not.toHaveBeenCalled();
    });

    it('rejects a duplicate contact email before writing either record', async () => {
      tx.user.findFirst.mockResolvedValue({ id: 99 });
      await expect(
        registerCustomerAccount(
          prisma,
          { contactEmail: 'taken@example.com' },
          'identity',
          3,
          mobile,
          null,
          { challengeCreatedAt, lookupOnly: false },
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(tx.customerProfile.updateMany).not.toHaveBeenCalled();
      expect(tx.customerProfile.create).not.toHaveBeenCalled();
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(tx.authProfile.create).not.toHaveBeenCalled();
    });

    it('keeps lookup and linked-account retries free of contact writes', async () => {
      const args = { contactEmail: 'contact@example.com' };
      await expect(
        registerCustomerAccount(prisma, args, 'identity', 3, mobile, null, {
          challengeCreatedAt,
          lookupOnly: true,
        }),
      ).resolves.toBeNull();
      tx.authProfile.findUnique.mockResolvedValue({ user: account });
      await expect(
        registerCustomerAccount(prisma, args, 'identity', 3, mobile, null, {
          challengeCreatedAt,
          lookupOnly: false,
        }),
      ).resolves.toMatchObject({ id: account.id });
      expect(tx.customerProfile.updateMany).not.toHaveBeenCalled();
      expect(tx.user.updateMany).not.toHaveBeenCalled();
      expect(tx.user.create).not.toHaveBeenCalled();
    });

    it('links one active unlinked customer after registration completes', async () => {
      await expect(registerPhone(true)).resolves.toBeNull();
      expect(tx.user.create).not.toHaveBeenCalled();
      await expect(registerPhone(false)).resolves.toMatchObject({
        customerProfileId: 301,
      });
      expect(tx.customerPhoneLinkApproval.deleteMany).not.toHaveBeenCalled();
    });

    it('requires a fresh code after support approval for a record with parcel history', async () => {
      tx.parcel.findFirst.mockResolvedValue({ id: 1 });
      await expect(registerPhone(true)).rejects.toMatchObject({ status: 409 });
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(tx.customerPhoneLinkApproval.findFirst).toHaveBeenCalledWith({
        where: {
          customerProfileId: 301,
          phone: mobile.e164,
          approvedAt: { lt: challengeCreatedAt },
          expiresAt: { gt: expect.any(Date) },
        },
      });
      tx.customerPhoneLinkApproval.findFirst.mockResolvedValueOnce({
        customerProfileId: 301,
      });
      await expect(registerPhone(true)).resolves.toBeNull();
      expect(tx.customerPhoneLinkApproval.deleteMany).not.toHaveBeenCalled();
      tx.customerPhoneLinkApproval.deleteMany.mockResolvedValueOnce({
        count: 1,
      });
      await expect(registerPhone(false)).resolves.toMatchObject({
        customerProfileId: 301,
      });
      expect(tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'UPDATE',
          entityId: '301',
        }),
      });
    });

    it('retries a concurrent registration and returns the account created by the winner', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 301 }]);
      tx.authProfile.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ user: account });
      tx.user.create.mockRejectedValueOnce({ code: 'P2002' });
      await expect(registerPhone(false)).resolves.toMatchObject({
        id: account.id,
      });
      expect(tx.user.create).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });
  });
});
