import { CustomersService } from './customers.service';
describe('customer contact phone isolation', () => {
  it('changes only the customer association and invalidates its consent', async () => {
    const phone = { id: 4, countryCode: '+44', number: '7700900000' };
    const prisma: any = {
      customerProfile: {
        findUnique: jest.fn().mockResolvedValue({ phoneId: 4 }),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      phone: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(phone),
        update: jest.fn(),
        upsert: jest.fn().mockResolvedValue({ id: 5 }),
      },
      customerNotificationConsentEvent: {
        findFirst: jest
          .fn()
          .mockResolvedValue({
            id: 1,
            recordedAt: new Date(),
            action: 'GRANTED',
            phoneE164: '+447700900000',
          }),
        create: jest.fn(),
      },
      $queryRaw: jest.fn(),
    };
    prisma.$transaction = jest.fn(async (fn) => fn(prisma));
    const service = new CustomersService(
      prisma,
      { logUserAction: jest.fn() } as any,
      {} as any,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 301 } as any);
    await service.update(
      301,
      { phoneNumber: { number: '7700900001' } } as any,
      3,
    );
    expect(prisma.phone.update).not.toHaveBeenCalled();
    expect(prisma.customerProfile.update).toHaveBeenCalledWith({
      where: { id: 301 },
      data: { phoneId: 5 },
    });
    expect(prisma.customerNotificationConsentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'PHONE_CHANGED' }),
      }),
    );
    expect(phone.number).toBe('7700900000');
  });
});
