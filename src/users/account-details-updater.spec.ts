import { AccountDetailsUpdater } from './account-details-updater';
describe('shared account details updater', () => {
  let prisma: any;
  let auth: any;
  let service: AccountDetailsUpdater;
  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 21,
          businessId: 3,
          email: 'old@example.com',
          phoneNumber: { countryCode: '+44', number: '7700900000' },
        }),
        update: jest.fn(),
      },
      phone: { upsert: jest.fn().mockResolvedValue({ id: 5 }) },
      authProfile: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 1, providerId: 'identity' }),
        update: jest.fn(),
      },
    };
    prisma.$transaction = jest.fn(async (fn) => fn(prisma));
    auth = {
      getUserById: jest.fn().mockResolvedValue({
        data: {
          user: { email: 'old@example.com', email_confirmed_at: null },
        },
      }),
      updateUserById: jest.fn().mockResolvedValue({ error: null }),
    };
    service = new AccountDetailsUpdater(prisma, {
      client: { auth: { admin: auth } },
    } as any);
  });
  it('changes login email in both systems without confirming a prepared identity', async () => {
    prisma.user.findFirst
      .mockResolvedValueOnce({
        id: 21,
        businessId: 3,
        email: 'old@example.com',
      })
      .mockResolvedValueOnce(null);
    await service.update(21, 3, { email: 'NEW@EXAMPLE.COM' });
    expect(auth.updateUserById).toHaveBeenCalledWith('identity', {
      email: 'new@example.com',
      email_confirm: false,
    });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { email: 'new@example.com' } }),
    );
    expect(prisma.authProfile.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { email: 'new@example.com' },
    });
  });
  it('replaces or clears the user phone association without modifying customer contacts', async () => {
    await service.update(21, 3, {
      phoneCountryCode: '+44',
      phoneNumber: '7700900001',
    });
    expect(prisma.user.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { phoneId: 5 } }),
    );
    await service.update(21, 3, { clearPhone: true });
    expect(prisma.user.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { phoneId: null } }),
    );
    expect(auth.updateUserById).not.toHaveBeenCalled();
  });
  it('compensates a login-email change when the database fails', async () => {
    prisma.user.findFirst
      .mockResolvedValueOnce({
        id: 21,
        businessId: 3,
        email: 'old@example.com',
      })
      .mockResolvedValueOnce(null);
    prisma.$transaction.mockRejectedValue(
      new Error('database fixture failure'),
    );
    await expect(
      service.update(21, 3, { email: 'new@example.com' }),
    ).rejects.toThrow('database fixture failure');
    expect(auth.updateUserById).toHaveBeenLastCalledWith('identity', {
      email: 'old@example.com',
      email_confirm: false,
    });
  });
  it('confirms an older applicant without requesting an email', async () => {
    await service.confirmEmailForApproval({ id: 21, email: 'old@example.com' });
    expect(auth.updateUserById).toHaveBeenCalledWith('identity', {
      email_confirm: true,
    });
  });
  it('skips identities already confirmed and rejects mismatched identities', async () => {
    auth.getUserById.mockResolvedValue({
      data: {
        user: { email: 'old@example.com', email_confirmed_at: '2026-12-09' },
      },
    });
    await service.confirmEmailForApproval({ id: 21, email: 'old@example.com' });
    expect(auth.updateUserById).not.toHaveBeenCalled();
    await expect(
      service.confirmEmailForApproval({ id: 21, email: 'another@example.com' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(auth.updateUserById).not.toHaveBeenCalled();
  });
  it('does not continue approval when Supabase confirmation fails', async () => {
    auth.updateUserById.mockResolvedValue({ error: { message: 'offline' } });
    await expect(
      service.confirmEmailForApproval({ id: 21, email: 'old@example.com' }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
