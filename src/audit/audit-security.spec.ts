import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { UserType } from '@prisma/client';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditService } from './audit.service';
import { sanitizeAuditMetadata } from './audit-metadata';

describe('audit security boundaries', () => {
  const rows = [
    {
      id: 1,
      businessId: 10,
      userId: 7,
      action: 'LOGIN',
      entityType: 'Authentication',
      endpoint: '/auth/login?token=old-secret',
      metadata: {
        responseData: { token: 'old-secret' },
        nested: [{ refresh_token: 'nested-secret' }],
      },
    },
    {
      id: 2,
      businessId: 20,
      userId: 8,
      action: 'CREATE',
      entityType: 'Parcel',
      metadata: {},
    },
  ];
  let prisma: any;
  let service: AuditService;
  let controller: AuditController;
  const actor = (flags = {}) =>
    ({
      id: 7,
      businessId: 10,
      type: UserType.Manager,
      isAdmin: false,
      isSuperAdmin: false,
      ...flags,
    }) as any;

  beforeEach(() => {
    const matches = (where: any) =>
      rows.filter(
        (row) =>
          row.businessId === where.businessId &&
          (!where.userId || row.userId === where.userId),
      );
    prisma = {
      auditLog: {
        findMany: jest.fn(({ where }) => Promise.resolve(matches(where))),
        count: jest.fn(({ where }) => Promise.resolve(matches(where).length)),
        create: jest.fn().mockResolvedValue({}),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ businessId: 10 }) },
    };
    service = new AuditService(prisma);
    controller = new AuditController(service);
  });

  it.each([
    { type: UserType.Manager },
    { type: UserType.Moderator },
    { isAdmin: true },
    { isSuperAdmin: true },
  ])(
    'scopes list, per-user logs and stats to the active business: %j',
    async (flags) => {
      const user = actor(flags);
      const result = await controller.getAuditLogs(user, 1, 50);
      expect(result.data.map((row) => row.id)).toEqual([1]);
      expect(result.pagination.total).toBe(1);
      expect((await controller.getUserAuditLogs(user, 8, 1, 50)).data).toEqual(
        [],
      );
      expect((await controller.getAuditStats(user)).totalLogs).toBe(1);
      for (const [args] of prisma.auditLog.findMany.mock.calls)
        expect(args.where.businessId).toBe(10);
      expect(JSON.stringify(result)).not.toMatch(/old-secret|nested-secret/);
    },
  );

  it('rejects business overrides from ordinary admins on every read', async () => {
    const user = actor({ isAdmin: true });
    await expect(
      controller.getAuditLogs(
        user,
        1,
        50,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '20',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.getUserAuditLogs(user, 8, 1, 50, '20'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.getAuditStats(user, '20')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });

  it('allows a deliberate superadmin business override without returning every business', async () => {
    const result = await controller.getUserAuditLogs(
      actor({ isSuperAdmin: true }),
      8,
      1,
      50,
      '20',
    );
    expect(result.data.map((row) => row.id)).toEqual([2]);
  });

  it.each([undefined, null, 0, -1, NaN])(
    'fails closed for missing/invalid service scope %s',
    async (businessId) => {
      await expect(
        service.getAuditLogs({ businessId } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
      expect(prisma.auditLog.count).not.toHaveBeenCalled();
    },
  );

  it('fails closed for a missing authenticated business and invalid pagination', async () => {
    await expect(
      controller.getAuditStats(actor({ businessId: undefined })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.getAuditLogs(actor(), 0, 50),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.getAuditLogs(actor(), 1, -5),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sanitizes nested manual audit data before persistence and resolves an omitted business from its actor', async () => {
    await service.log({
      userId: 7,
      action: 'UPDATE',
      entityType: 'User',
      description: 'Updated user',
      metadata: {
        updatedFields: ['firstName'],
        nested: [
          {
            Authorization: 'Bearer secret',
            access_token: 'secret',
            temporaryPassword: 'secret',
            api_key: 'secret',
            tokenHash: 'secret',
          },
        ],
      },
    });
    const data = prisma.auditLog.create.mock.calls[0][0].data;
    expect(data.businessId).toBe(10);
    expect(data.metadata.updatedFields).toEqual(['firstName']);
    expect(JSON.stringify(data)).not.toContain('secret');
  });

  it('bounds cyclic metadata without changing the source object', () => {
    const metadata: any = { paymentId: 12 };
    metadata.child = metadata;
    expect(() => JSON.stringify(sanitizeAuditMetadata(metadata))).not.toThrow();
    expect(metadata.child).toBe(metadata);
  });
});

describe('HTTP audit payload privacy', () => {
  it('does not try to persist a failed readiness probe back to the unhealthy database', async () => {
    const log = jest.fn();
    const interceptor = new AuditInterceptor({ log } as any);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', path: '/health' }),
        getResponse: () => ({ statusCode: 503 }),
      }),
    } as unknown as ExecutionContext;
    await expect(
      lastValueFrom(
        interceptor.intercept(context, {
          handle: () => throwError(() => new Error('database unavailable')),
        }),
      ),
    ).rejects.toThrow();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'omits credentials, bodies, query strings and error details (failed=%s)',
    async (failed) => {
      const log = jest.fn().mockResolvedValue(undefined);
      const interceptor = new AuditInterceptor({ log } as any);
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'POST',
            path: '/auth/login',
            url: '/auth/login?token=secret',
            route: { path: '/auth/login' },
            body: { password: 'secret', nested: { refreshToken: 'secret' } },
            query: { token: 'secret' },
            get: () => 'test',
            currentUser: undefined,
          }),
          getResponse: () => ({ statusCode: failed ? 400 : 200 }),
        }),
      } as unknown as ExecutionContext;
      const response = {
        token: 'secret',
        refreshToken: 'secret',
        user: { id: 7, businessId: 10 },
      };
      const observable = interceptor.intercept(context, {
        handle: () =>
          failed ? throwError(() => new Error('secret')) : of(response),
      });
      if (failed)
        await expect(lastValueFrom(observable)).rejects.toThrow('secret');
      else await expect(lastValueFrom(observable)).resolves.toBe(response);
      expect(log).toHaveBeenCalledTimes(1);
      const audit = log.mock.calls[0][0];
      expect(JSON.stringify(audit)).not.toContain('secret');
      expect(audit.action).toBe('LOGIN');
      expect(audit.metadata.outcome).toBe(failed ? 'failure' : 'success');
      if (!failed) expect(audit).toMatchObject({ userId: 7, businessId: 10 });
    },
  );

  it.each([false, true])(
    'attributes authenticated HTTP writes and failures to the actor business (failed=%s)',
    async (failed) => {
      const log = jest.fn().mockResolvedValue(undefined);
      const interceptor = new AuditInterceptor({ log } as any);
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'PATCH',
            path: '/parcels/12',
            route: { path: '/parcels/:id' },
            body: { businessId: 20 },
            query: { businessId: 20 },
            get: () => 'test',
            currentUser: { id: 7, businessId: 10 },
          }),
          getResponse: () => ({ statusCode: 200 }),
        }),
      } as unknown as ExecutionContext;
      const result = lastValueFrom(
        interceptor.intercept(context, {
          handle: () =>
            failed
              ? throwError(() => new Error('failed'))
              : of({ businessId: 20 }),
        }),
      );
      if (failed) await expect(result).rejects.toThrow();
      else await result;
      expect(log.mock.calls[0][0]).toMatchObject({
        businessId: 10,
        userId: 7,
        entityType: 'Parcel',
        entityId: '12',
      });
    },
  );
});
