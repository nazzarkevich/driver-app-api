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
it('sends the dedicated template with the configured origin, fragment secret, and no tracking', async () => {
  const service = new EmailService(
    new ConfigService({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 'test',
      EMAIL_FROM: 'Solovey UK <noreply@solovey.uk>',
      ADMIN_PANEL_URL: 'https://admin-staging.solovey.uk',
    }),
  );
  service.onModuleInit();
  const token = 'a'.repeat(56);
  await service.sendPasswordRecovery('olena@example.com', token);
  const client = (Resend as unknown as jest.Mock).mock.results.at(-1).value;
  expect(client.emails.send).toHaveBeenCalledWith(
    {
      from: 'Solovey UK <noreply@solovey.uk>',
      to: 'olena@example.com',
      template: {
        id: 'staff-password-reset',
        variables: {
          RESET_URL: `https://admin-staging.solovey.uk/reset-password#token_hash=${token}`,
        },
      },
    },
    { idempotencyKey: expect.stringMatching(/^password-reset\//) },
  );
  client.emails.send.mockResolvedValueOnce({
    data: null,
    error: { name: 'validation_error' },
  });
  await expect(
    service.sendPasswordRecovery('olena@example.com', token),
  ).rejects.toThrow('recovery_email_failed');
});
