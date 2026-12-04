import { CustomersService } from './customers.service';

// Exercise consent decisions without a database or unrelated external services.
describe('customer WhatsApp consent', () => {
  const phone = { countryCode: '+44', number: '7700900000' };
  let prisma: any;
  let service: CustomersService;
  beforeEach(() => {
    prisma = {
      customerProfile: {
        findFirst: jest.fn().mockResolvedValue({ id: 1, phoneNumber: phone }),
      },
      customerNotificationConsentEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      $queryRaw: jest.fn(),
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    service = new CustomersService(prisma, {} as any, {} as any);
  });
  it('does not infer consent for existing customers', async () => {
    expect(await service.resolveWhatsAppParcelStatusRecipient(3, 1)).toBeNull();
  });
  it('uses a grant only for the current phone and business', async () => {
    prisma.customerNotificationConsentEvent.findMany.mockResolvedValue([
      { action: 'GRANTED', phoneE164: '+447700900000' },
    ]);
    expect(await service.resolveWhatsAppParcelStatusRecipient(3, 1)).toBe(
      '+447700900000',
    );
    expect(prisma.customerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 1, businessId: 3 }),
      }),
    );
    prisma.customerNotificationConsentEvent.findMany.mockResolvedValue([
      { action: 'GRANTED', phoneE164: '+380501234567' },
    ]);
    expect(await service.resolveWhatsAppParcelStatusRecipient(3, 1)).toBeNull();
  });
  it.each(['WITHDRAWN', 'PHONE_CHANGED'])(
    'does not reactivate an earlier grant after %s',
    async (action) => {
      prisma.customerNotificationConsentEvent.findMany.mockResolvedValue([
        { action, phoneE164: '+447700900000' },
        { action: 'GRANTED', phoneE164: '+447700900000' },
      ]);
      expect(
        await service.resolveWhatsAppParcelStatusRecipient(3, 1),
      ).toBeNull();
    },
  );
  it('rejects customers outside the requested business', async () => {
    prisma.customerProfile.findFirst.mockResolvedValue(null);
    expect(await service.resolveWhatsAppParcelStatusRecipient(4, 1)).toBeNull();
    await expect(service.withdrawNotificationConsent(1, 4, 2)).rejects.toThrow(
      'Customer profile not found',
    );
    expect(
      prisma.customerNotificationConsentEvent.create,
    ).not.toHaveBeenCalled();
  });
  it('records withdrawal once under a customer row lock', async () => {
    prisma.customerNotificationConsentEvent.findFirst.mockResolvedValue({
      id: 10,
      customerProfileId: 1,
      action: 'GRANTED',
      phoneE164: '+447700900000',
      recordedAt: new Date(),
      recordedByUserId: 2,
      captureMethod: 'STAFF_VERBAL',
    });
    await service.withdrawNotificationConsent(1, 3, 9);
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.customerNotificationConsentEvent.create).toHaveBeenCalledWith(
      {
        data: expect.objectContaining({
          action: 'WITHDRAWN',
          recordedByUserId: 9,
        }),
      },
    );
    prisma.customerNotificationConsentEvent.findFirst.mockResolvedValue({
      action: 'WITHDRAWN',
    });
    await service.withdrawNotificationConsent(1, 3, 9);
    expect(
      prisma.customerNotificationConsentEvent.create,
    ).toHaveBeenCalledTimes(1);
  });
});
