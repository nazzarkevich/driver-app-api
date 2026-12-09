import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Resend } from 'resend';
import { createHash, randomUUID } from 'crypto';

export const STAFF_EMAIL_TEMPLATES = {
  registration: 'staff-registration-pending',
  approval: 'staff-registration-approved',
} as const;

@Injectable()
export class EmailService implements OnModuleInit {
  enabled = false;
  private client: Resend;
  private from: string;
  private loginUrl: string;
  private namespace: string;

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    this.enabled = this.config.get<string>('EMAIL_ENABLED') === 'true';
    if (!this.enabled) return;
    const key = this.config.get<string>('RESEND_API_KEY');
    this.from = this.config.get<string>('EMAIL_FROM');
    const panelUrl = this.config.get<string>('ADMIN_PANEL_URL');
    if (!key || !this.from || !panelUrl) {
      throw new Error(
        'Email delivery requires RESEND_API_KEY, EMAIL_FROM and ADMIN_PANEL_URL',
      );
    }
    const url = new URL(panelUrl);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    ) {
      throw new Error('ADMIN_PANEL_URL must be an HTTPS origin');
    }
    if (!/^Solovey(?: UK)? <[^<>\s]+@solovey\.uk>$/.test(this.from)) {
      throw new Error('EMAIL_FROM must use the verified solovey.uk domain');
    }
    this.from = this.from.replace(/^Solovey(?: UK)? </, 'Solovey UK <');
    this.loginUrl = new URL('/login', url).href;
    this.namespace = createHash('sha256')
      .update(url.origin)
      .digest('hex')
      .slice(0, 16);
    this.client = new Resend(key);
  }

  async enqueueStaffEmail(
    tx: Prisma.TransactionClient,
    user: { id: number; businessId: number; email: string },
    event: keyof typeof STAFF_EMAIL_TEMPLATES,
  ) {
    if (!this.enabled) return;
    const eventKey = `staff-${event}/${this.namespace}/${user.id}`;
    await tx.emailOutbox.upsert({
      where: { eventKey },
      update: {},
      create: {
        eventKey,
        userId: user.id,
        businessId: user.businessId,
        event,
        payload: {
          from: this.from,
          to: user.email,
          template: {
            id: STAFF_EMAIL_TEMPLATES[event],
            variables: event === 'approval' ? { LOGIN_URL: this.loginUrl } : {},
          },
        },
      },
    });
  }

  async sendPasswordRecovery(email: string, tokenHash: string) {
    if (!this.enabled) throw new Error('recovery_email_disabled');
    const url = new URL('/reset-password', this.loginUrl);
    url.hash = new URLSearchParams({ token_hash: tokenHash }).toString();
    let timeout: ReturnType<typeof setTimeout>;
    try {
      const result = await Promise.race([
        this.client.emails.send(
          {
            from: this.from,
            to: email,
            template: {
              id: 'staff-password-reset',
              variables: { RESET_URL: url.href },
            },
          },
          {
            idempotencyKey: `password-reset/${this.namespace}/${randomUUID()}`,
          },
        ),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('recovery_email_timeout')),
            10000,
          );
          timeout.unref();
        }),
      ]);
      if (result.error || !result.data?.id)
        throw new Error('recovery_email_failed');
    } finally {
      clearTimeout(timeout);
    }
  }

  send(payload: Prisma.JsonValue, eventKey: string) {
    return this.client.emails.send(
      payload as unknown as Parameters<Resend['emails']['send']>[0],
      { idempotencyKey: eventKey },
    );
  }
}
