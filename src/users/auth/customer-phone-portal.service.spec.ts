import { Logger } from '@nestjs/common';
import { constants, generateKeyPairSync, sign } from 'node:crypto';
import { Webhook } from 'standardwebhooks';
import * as registration from './customer-registration';
import {
  CustomerPhonePortalService,
  portalMobile,
} from './customer-phone-portal.service';

describe('customer phone portal', () => {
  const secret = Buffer.alloc(32, 7).toString('base64');
  const id = 'ccf9ce8e-7bc6-4a2f-8fe1-20b3120b187c';
  const phone = '+447400123456';
  let service: CustomerPhonePortalService;
  let prisma: any;
  let challenge: any;
  let auth: any;
  let fetchMock: jest.SpyInstance;
  const env = process.env;

  beforeEach(() => {
    process.env = {
      ...env,
      CUSTOMER_PHONE_SMS_HOOK_SECRET: 'v1,whsec_' + secret,
      CUSTOMER_PHONE_PRELUDE_TOKEN: 'test',
    };
    challenge = {
      id,
      phone,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 300_000),
    };
    prisma = {
      $transaction: async (fn) => fn(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      customerPhoneDeliveryAttempt: { findUnique: jest.fn() },
      customerPhoneRateEvent: {
        count: jest.fn().mockResolvedValue(0),
        createMany: jest.fn(),
      },
      customerPhoneChallenge: {
        findUnique: jest.fn(({ where }) =>
          where.id === id ? challenge : null,
        ),
        findFirst: jest.fn().mockResolvedValue(challenge),
        update: jest.fn(async ({ data }) => Object.assign(challenge, data)),
        updateMany: jest.fn(async ({ where, data }) => {
          if (
            where.expiresAt &&
            (challenge.consumedAt || challenge.expiresAt <= where.expiresAt.gt)
          )
            return { count: 0 };
          Object.assign(challenge, data);
          return { count: 1 };
        }),
      },
      authProfile: { findUnique: jest.fn().mockResolvedValue(null) },
      user: { findFirst: jest.fn() },
    };
    auth = {
      verifyOtp: jest.fn().mockResolvedValue({ data: {} }),
      getUser: jest.fn(),
      setSession: jest.fn(async (session) => ({
        data: { session, user: { id: 'identity' } },
      })),
      updateUser: jest.fn().mockResolvedValue({ error: null }),
      signInWithPassword: jest.fn(),
      signInWithOtp: jest.fn(),
      refreshSession: jest.fn(),
      admin: {
        signOut: jest.fn().mockResolvedValue({ error: null }),
        updateUserById: jest.fn().mockResolvedValue({ error: null }),
      },
    };
    service = new CustomerPhonePortalService(
      prisma,
      { client: { auth }, createAuthClient: () => ({ auth }) } as any,
      { getDefaultBusinessId: jest.fn().mockResolvedValue(1) } as any,
    );
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'success', channels: ['telegram', 'sms'] }),
    } as Response);
  });

  afterEach(() => {
    fetchMock.mockRestore();
    process.env = env;
  });

  function webhook(payloadPhone = phone) {
    const payload = JSON.stringify({
      user: { id: 'identity', phone: payloadPhone },
      sms: { otp: '123456' },
    });
    const now = new Date();
    const webhookId = 'test-hook-id';
    return {
      raw: Buffer.from(payload),
      headers: {
        'webhook-id': webhookId,
        'webhook-timestamp': String(Math.floor(now.getTime() / 1000)),
        'webhook-signature': new Webhook(secret).sign(webhookId, now, payload),
      },
    };
  }

  it.each([
    ['GB', '07400 123456', phone],
    ['UA', '067 123 4567', '+380671234567'],
  ])('normalizes a %s mobile', (country, input, e164) => {
    expect(portalMobile(country, input).e164).toBe(e164);
  });

  it.each([
    ['GB', '020 7123 4567'],
    ['UA', '044 123 4567'],
    ['GB', '+380671234567'],
    ['US', '6501234567'],
  ])('rejects a phone outside the %s mobile range', (country, input) =>
    expect(() => portalMobile(country, input)).toThrow(),
  );

  it('forwards the signed Supabase OTP with automatic routing', async () => {
    const { raw, headers } = webhook();
    await expect(service.sendHook(raw, headers)).resolves.toEqual({});
    expect(prisma.customerPhoneChallenge.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        phone,
        webhookId: null,
        consumedAt: null,
      }),
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      target: { type: 'phone_number', value: phone },
      options: { method: 'message', locale: 'uk', custom_code: '123456' },
    });
    prisma.customerPhoneChallenge.findUnique.mockResolvedValueOnce(challenge);
    await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
      status: 403,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('enables tracking with the request ID from Prelude and never uses the route order as confirmation', async () => {
    process.env.CUSTOMER_PHONE_PRELUDE_WEBHOOK_PUBLIC_KEY = 'configured';
    process.env.CUSTOMER_PHONE_PRELUDE_CALLBACK_URL =
      'https://example.test/prelude-delivery-hook';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: 'success',
        request_id: 'provider-request',
        channels: ['whatsapp', 'sms'],
      }),
    });
    const { raw, headers } = webhook();
    await service.sendHook(raw, headers);
    expect(challenge.preludeRequestId).toBe('provider-request');
    expect(
      JSON.parse(fetchMock.mock.calls[0][1].body).options.callback_url,
    ).toBe('https://example.test/prelude-delivery-hook');
    prisma.customerPhoneDeliveryAttempt.findUnique.mockResolvedValueOnce(null);
    await expect(service.deliveryStatus(id)).resolves.toEqual({
      channel: null,
    });
    prisma.customerPhoneDeliveryAttempt.findUnique.mockResolvedValueOnce({
      channel: 'sms',
    });
    await expect(service.deliveryStatus(id)).resolves.toEqual({
      channel: 'sms',
    });
    prisma.customerPhoneDeliveryAttempt.findUnique.mockResolvedValueOnce({
      channel: 'viber',
    });
    await expect(service.deliveryStatus(id)).resolves.toEqual({
      channel: null,
    });
  });

  it('accepts signed attempt events and ignores unsupported channels', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.CUSTOMER_PHONE_PRELUDE_WEBHOOK_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const time = new Date();
    const signedAttempt = (channel: string, number: string) => {
      const raw = Buffer.from(
        JSON.stringify({
          type: 'verify.attempt',
          payload: {
            request_id: 'provider-request',
            time: time.toISOString(),
            channel,
            target: { type: 'phone_number', value: number },
          },
        }),
      );
      const signature = sign('sha256', raw, {
        key: privateKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_MAX_SIGN,
      });
      return {
        raw,
        header: 'rsassa-pss-sha256=' + signature.toString('base64url'),
      };
    };

    const uk = signedAttempt('whatsapp', phone);
    await expect(
      service.recordDeliveryAttempt(uk.raw, 'invalid'),
    ).rejects.toMatchObject({ status: 401 });
    await service.recordDeliveryAttempt(uk.raw, uk.header);
    expect(prisma.$executeRaw).toHaveBeenCalledWith(
      expect.any(Array),
      'provider-request',
      'whatsapp',
      time,
    );

    const invalid = signedAttempt('viber', phone);
    await service.recordDeliveryAttempt(invalid.raw, invalid.header);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    const ukraine = signedAttempt('viber', '+380671234567');
    await service.recordDeliveryAttempt(ukraine.raw, ukraine.header);
    expect(prisma.$executeRaw).toHaveBeenCalledWith(
      expect.any(Array),
      'provider-request',
      'viber',
      time,
    );
  });

  it('rejects an invalid signature, a request without a pending challenge and a staff identity', async () => {
    const { raw, headers } = webhook();
    await expect(
      service.sendHook(raw, { ...headers, 'webhook-signature': 'invalid' }),
    ).rejects.toMatchObject({ status: 401 });
    prisma.customerPhoneChallenge.findFirst.mockResolvedValueOnce(null);
    await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
      status: 403,
    });
    prisma.authProfile.findUnique.mockResolvedValueOnce({
      user: { type: 'Manager' },
    });
    await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
      status: 403,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs the provider status and error code without logging the provider payload', async () => {
    const warning = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    try {
      const requestId = '3d19215e-2991-4a05-a41a-527314e6ff6a';
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          code: 'custom_code_not_allowed',
          request_id: requestId,
          message: 'upstream message containing phone and OTP',
          phone,
          code_value: '123456',
        }),
      });
      const { raw, headers } = webhook();
      await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
        status: 503,
      });
      expect(warning).toHaveBeenCalledWith({
        event: 'Prelude customer phone delivery request failed',
        country: 'GB',
        httpStatus: 403,
        reason: 'custom_code_not_allowed',
        requestId,
      });
      expect(challenge.deliveredAt).toBeUndefined();
    } finally {
      warning.mockRestore();
    }
  });

  it.each([
    [
      'region_blocked_by_customer',
      'phone_number',
      'region_blocked_by_customer',
      'phone_number',
    ],
    ['invalid_request', 'options.locale', 'invalid_request', 'options.locale'],
    ['123456', phone, 'http_error', undefined],
  ])(
    'keeps actionable Prelude error codes and parameter names (%s)',
    async (code, param, reason, providerParam) => {
      const warning = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 400,
          json: async () => ({ code, param }),
        });
        const { raw, headers } = webhook('+380671234567');
        await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
          status: 503,
        });
        expect(warning).toHaveBeenCalledWith({
          event: 'Prelude customer phone delivery request failed',
          country: 'UA',
          httpStatus: 400,
          reason,
          requestId: undefined,
          ...(providerParam && { providerParam }),
        });
      } finally {
        warning.mockRestore();
      }
    },
  );

  it('rejects a UK delivery response that includes Viber', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'success', channels: ['viber'] }),
    });
    const { raw, headers } = webhook();
    await expect(service.sendHook(raw, headers)).rejects.toMatchObject({
      status: 503,
    });
    expect(challenge.deliveredAt).toBeUndefined();
  });

  it('counts wrong and expired checks and only sends a matching live code to Supabase once', async () => {
    const { raw, headers } = webhook();
    await service.sendHook(raw, headers);
    await expect(service.verify(id, '000000', 'test-ip')).rejects.toMatchObject(
      { status: 401 },
    );
    challenge.expiresAt = new Date(0);
    await expect(service.verify(id, '123456', 'test-ip')).rejects.toMatchObject(
      { status: 401 },
    );
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    challenge.expiresAt = new Date(Date.now() + 10_000);
    await expect(service.verify(id, '123456', 'test-ip')).rejects.toMatchObject(
      { status: 401 },
    );
    await expect(service.verify(id, '123456', 'test-ip')).rejects.toMatchObject(
      { status: 401 },
    );
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      phone,
      token: '123456',
      type: 'sms',
    });
    expect(prisma.customerPhoneRateEvent.createMany).toHaveBeenCalledTimes(4);
  });

  it('sets the Supabase display name after the customer names are saved', async () => {
    challenge.identityId = 'identity';
    challenge.enrollmentUntil = new Date(Date.now() + 60_000);
    prisma.customerPhoneChallenge.findUnique.mockResolvedValueOnce(challenge);
    auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'identity',
          phone,
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    const customer = { id: 24, firstName: 'Олена', lastName: 'Коваль' };
    const register = jest
      .spyOn(registration, 'registerCustomerAccount')
      .mockResolvedValue(customer as any);
    try {
      await expect(
        service.enroll(
          'access',
          ' Олена ',
          ' Коваль ',
          undefined,
          'A strong test password',
          'refresh',
        ),
      ).resolves.toMatchObject({ user: customer });
      expect(auth.updateUser).toHaveBeenCalledWith({
        password: 'A strong test password',
      });
      expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(
        register.mock.invocationCallOrder[0],
      );
      expect(auth.admin.updateUserById).toHaveBeenCalledWith('identity', {
        user_metadata: { display_name: 'Олена Коваль' },
      });
    } finally {
      register.mockRestore();
    }
  });

  it.each(['', 'Existing name'])(
    'fills blank display names at phone sign-in and preserves existing ones (%s)',
    async (displayName) => {
      const { raw, headers } = webhook();
      await service.sendHook(raw, headers);
      const session = { access_token: 'access', refresh_token: 'refresh' };
      auth.verifyOtp.mockResolvedValue({
        data: {
          session,
          user: {
            id: 'identity',
            phone,
            phone_confirmed_at: new Date().toISOString(),
            user_metadata: { display_name: displayName },
          },
        },
      });
      auth.admin.updateUserById.mockRejectedValue(
        new Error('Supabase unavailable'),
      );
      const customer = { id: 24, firstName: 'Олена', lastName: 'Коваль' };
      const register = jest
        .spyOn(registration, 'registerCustomerAccount')
        .mockResolvedValue(customer as any);
      try {
        await expect(service.verify(id, '123456', 'test-ip')).resolves.toEqual({
          user: customer,
          session,
          canSetPassword: true,
        });
        if (!displayName) {
          expect(auth.admin.updateUserById).toHaveBeenCalledWith('identity', {
            user_metadata: { display_name: 'Олена Коваль' },
          });
        } else {
          expect(auth.admin.updateUserById).not.toHaveBeenCalled();
        }
      } finally {
        register.mockRestore();
      }
    },
  );

  it('signs in with a phone and password without requesting a code', async () => {
    const customer = { id: 24, firstName: 'Олена', lastName: 'Коваль' };
    const session = { access_token: 'access', refresh_token: 'refresh' };
    auth.signInWithPassword.mockResolvedValue({
      data: {
        session,
        user: {
          id: 'identity',
          phone,
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    prisma.user.findFirst.mockResolvedValue(customer);

    await expect(
      service.signInWithPassword(
        'GB',
        '07400 123456',
        'test password',
        'test-ip',
      ),
    ).resolves.toEqual({ user: customer, session });
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      phone,
      password: 'test password',
    });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      prisma.customerPhoneRateEvent.createMany.mock.calls[0][0].data,
    ).toEqual([
      expect.objectContaining({
        key: expect.stringMatching(/^password:phone:/),
      }),
      expect.objectContaining({ key: expect.stringMatching(/^password:ip:/) }),
    ]);
  });

  it('rejects unsupported numbers, invalid passwords and accounts without active customer access', async () => {
    await expect(
      service.signInWithPassword(
        'US',
        '6501234567',
        'test password',
        'test-ip',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();

    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { status: 400 },
    });
    await expect(
      service.signInWithPassword('GB', phone, 'test password', 'test-ip'),
    ).rejects.toMatchObject({ status: 401 });
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {
        session: {},
        user: {
          id: 'identity',
          phone,
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.signInWithPassword('GB', phone, 'test password', 'test-ip'),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('requires a fresh one-use phone proof to set a password on a linked account', async () => {
    const password = 'A strong test password';
    await expect(
      service.setPassword('ordinary-password-session', password, 'refresh'),
    ).rejects.toMatchObject({ status: 401 });
    expect(auth.updateUser).not.toHaveBeenCalled();

    Object.assign(challenge, {
      identityId: 'identity',
      enrollmentDigest: 'code-proof',
      enrollmentUntil: new Date(Date.now() + 60_000),
    });
    prisma.customerPhoneChallenge.findUnique.mockResolvedValue(challenge);
    auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'identity',
          phone,
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    prisma.user.findFirst.mockResolvedValue({ id: 24 });
    await expect(
      service.setPassword('verified-phone-session', password, 'refresh'),
    ).resolves.toEqual({
      access_token: 'verified-phone-session',
      refresh_token: 'refresh',
    });
    expect(auth.updateUser).toHaveBeenCalledWith({ password });
    expect(prisma.customerPhoneChallenge.updateMany).toHaveBeenCalledWith({
      where: {
        id,
        enrollmentDigest: 'code-proof',
        enrollmentUntil: { gt: expect.any(Date) },
      },
      data: { enrollmentUntil: null },
    });
    await expect(
      service.setPassword('verified-phone-session', password, 'refresh'),
    ).rejects.toMatchObject({ status: 401 });
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it('preserves the password of an existing email-based identity', async () => {
    Object.assign(challenge, {
      identityId: 'identity',
      enrollmentUntil: new Date(Date.now() + 60_000),
    });
    prisma.customerPhoneChallenge.findUnique.mockResolvedValue(challenge);
    auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'identity',
          phone,
          email: 'existing@example.com',
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    await expect(
      service.setPassword('access', 'A strong test password', 'refresh'),
    ).rejects.toMatchObject({ status: 403 });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not create a customer account when the password is missing or rejected', async () => {
    const register = jest.spyOn(registration, 'registerCustomerAccount');
    try {
      await expect(
        service.enroll(
          'access',
          'Олена',
          'Коваль',
          undefined,
          undefined,
          'refresh',
        ),
      ).rejects.toMatchObject({ status: 400 });

      const enrollmentUntil = new Date(Date.now() + 60_000);
      Object.assign(challenge, { identityId: 'identity', enrollmentUntil });
      prisma.customerPhoneChallenge.findUnique.mockResolvedValue(challenge);
      auth.getUser.mockResolvedValue({
        data: {
          user: {
            id: 'identity',
            phone,
            phone_confirmed_at: new Date().toISOString(),
          },
        },
      });
      auth.updateUser.mockResolvedValueOnce({
        error: { code: 'weak_password' },
      });
      await expect(
        service.enroll(
          'access',
          'Олена',
          'Коваль',
          undefined,
          'A strong test password',
          'refresh',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(register).not.toHaveBeenCalled();
      expect(challenge.enrollmentUntil).toEqual(enrollmentUntil);
    } finally {
      register.mockRestore();
    }
  });

  it('keeps an optional email as a contact detail and rejects malformed addresses', async () => {
    await expect(
      service.enroll(
        'access',
        'Олена',
        'Коваль',
        'invalid',
        'A strong test password',
        'refresh',
      ),
    ).rejects.toMatchObject({ status: 400 });
    Object.assign(challenge, {
      identityId: 'identity',
      enrollmentUntil: new Date(Date.now() + 60_000),
    });
    prisma.customerPhoneChallenge.findUnique.mockResolvedValueOnce(challenge);
    auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'identity',
          phone,
          phone_confirmed_at: new Date().toISOString(),
        },
      },
    });
    const register = jest
      .spyOn(registration, 'registerCustomerAccount')
      .mockResolvedValue({
        id: 24,
        firstName: 'Олена',
        lastName: 'Коваль',
      } as any);
    try {
      await service.enroll(
        'access',
        'Олена',
        'Коваль',
        ' Customer@Example.com ',
        'A strong test password',
        'refresh',
      );
      expect(register).toHaveBeenCalledWith(
        prisma,
        {
          firstName: 'Олена',
          lastName: 'Коваль',
          contactEmail: 'customer@example.com',
        },
        'identity',
        1,
        expect.objectContaining({ e164: phone }),
        null,
        expect.objectContaining({ lookupOnly: false }),
      );
    } finally {
      register.mockRestore();
    }
  });

  it('enforces cooldown across clients and refresh requires a linked active customer', async () => {
    await expect(service.start('GB', phone, 'second-ip')).rejects.toMatchObject(
      { status: 429 },
    );
    const session = { access_token: 'fresh', refresh_token: 'rotated' };
    auth.refreshSession.mockResolvedValue({
      data: { user: { id: 'identity' }, session },
    });
    prisma.user.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 123 });
    await expect(service.refresh('original')).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.refresh('original')).resolves.toEqual({
      session,
      user: { id: 123 },
    });
    await service.signOut('previous', 'original');
    expect(auth.admin.signOut).toHaveBeenCalledWith('fresh', 'local');
  });
});
