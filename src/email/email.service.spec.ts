import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
import { Resend } from 'resend';

jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: {
      send: jest
        .fn()
        .mockResolvedValue({ data: { id: 'email-1' }, error: null }),
    },
  })),
}));
function setup(overrides = {}) {
  const service = new EmailService(
    new ConfigService({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 'test',
      EMAIL_FROM: 'Solovey UK <noreply@solovey.uk>',
      ADMIN_PANEL_URL: 'https://admin-staging.solovey.uk',
      ...overrides,
    }),
  );
  return service;
}
describe('transactional email service', () => {
  it('is disabled by default and queues nothing until explicitly configured', async () => {
    const service = new EmailService(new ConfigService());
    service.onModuleInit();
    const tx = { emailOutbox: { upsert: jest.fn() } };
    await service.enqueueStaffEmail(
      tx as any,
      { id: 1, businessId: 3, email: 'test@example.com' },
      'registration',
    );
    expect(tx.emailOutbox.upsert).not.toHaveBeenCalled();
  });
  it.each([
    { RESEND_API_KEY: '' },
    { EMAIL_FROM: '' },
    { ADMIN_PANEL_URL: '' },
    { ADMIN_PANEL_URL: 'http://admin.solovey.uk' },
    { ADMIN_PANEL_URL: 'https://admin.solovey.uk?next=evil' },
    { EMAIL_FROM: 'Solovey <test@other.test>' },
  ])('rejects invalid enabled configuration %j', (config) => {
    expect(() => setup(config).onModuleInit()).toThrow();
  });
  it('isolates staging and production deduplication keys and login URLs', async () => {
    const keys = [];
    for (const origin of [
      'https://admin-staging.solovey.uk',
      'https://admin.solovey.uk',
    ]) {
      const service = setup({ ADMIN_PANEL_URL: origin });
      service.onModuleInit();
      const tx = { emailOutbox: { upsert: jest.fn() } };
      await service.enqueueStaffEmail(
        tx as any,
        { id: 7, businessId: 3, email: 'test@example.com' },
        'approval',
      );
      const event = tx.emailOutbox.upsert.mock.calls[0][0].create;
      keys.push(event.eventKey);
      expect(event.payload.template.variables.LOGIN_URL).toBe(
        `${origin}/login`,
      );
    }
    expect(new Set(keys).size).toBe(2);
  });
  it('normalizes an existing Solovey sender setting to Solovey UK', async () => {
    const service = setup({ EMAIL_FROM: 'Solovey <noreply@solovey.uk>' });
    service.onModuleInit();
    const tx = { emailOutbox: { upsert: jest.fn() } };
    await service.enqueueStaffEmail(
      tx as any,
      { id: 1, businessId: 3, email: 'test@example.com' },
      'registration',
    );
    expect(tx.emailOutbox.upsert.mock.calls[0][0].create.payload.from).toBe(
      'Solovey UK <noreply@solovey.uk>',
    );
  });
  it('snapshots immutable payloads with separate event keys and the configured login origin', async () => {
    const service = setup();
    service.onModuleInit();
    const tx = { emailOutbox: { upsert: jest.fn() } };
    const user = { id: 1, businessId: 3, email: 'test@example.com' };
    await service.enqueueStaffEmail(tx as any, user, 'registration');
    await service.enqueueStaffEmail(tx as any, user, 'approval');
    const [welcome, approval] = tx.emailOutbox.upsert.mock.calls.map(
      ([input]) => input,
    );
    expect(welcome.create.payload.template.id).toBe(
      'staff-registration-pending',
    );
    expect(welcome.create.eventKey).not.toBe(approval.create.eventKey);
    expect(approval.create.payload).toEqual({
      from: 'Solovey UK <noreply@solovey.uk>',
      to: user.email,
      template: {
        id: 'staff-registration-approved',
        variables: { LOGIN_URL: 'https://admin-staging.solovey.uk/login' },
      },
    });
    expect(approval.update).toEqual({});
    await service.send(approval.create.payload, approval.create.eventKey);
    const client = (Resend as unknown as jest.Mock).mock.results.at(-1).value;
    expect(client.emails.send).toHaveBeenCalledWith(approval.create.payload, {
      idempotencyKey: approval.create.eventKey,
    });
  });
});
