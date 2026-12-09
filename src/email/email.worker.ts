import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { EmailOutbox } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { EmailService } from './email.service';

const RETRY_DELAYS = [60, 300, 900, 3600, 14400, 28800, 3600];
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

@Injectable()
export class EmailWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EmailWorker.name);
  private timer: ReturnType<typeof setInterval>;
  private running = false;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emails: EmailService,
  ) {}

  onApplicationBootstrap() {
    if (!this.emails.enabled) return;
    this.timer = setInterval(() => void this.tick(), 5000);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running || this.stopping || !this.emails.enabled) return;
    this.running = true;
    try {
      for (let i = 0; i < 10 && !this.stopping; i++) {
        const token = randomUUID();
        const rows = await this.prisma.$queryRaw<EmailOutbox[]>`
          UPDATE "EmailOutbox" SET
            "status" = 'processing', "leaseToken" = ${token},
            "leaseUntil" = NOW() + INTERVAL '60 seconds',
            "firstAttemptAt" = COALESCE("firstAttemptAt", NOW()),
            "attempts" = "attempts" + 1, "updatedAt" = NOW()
          WHERE "id" = (
            SELECT e."id" FROM "EmailOutbox" e
            WHERE ((e."status" = 'pending' AND e."nextAttemptAt" <= NOW())
              OR (e."status" = 'processing' AND e."leaseUntil" <= NOW()))
              AND NOT EXISTS (
                SELECT 1 FROM "EmailOutbox" welcome
                WHERE e."event" = 'approval' AND welcome."userId" = e."userId"
                  AND welcome."event" = 'registration' AND welcome."status" != 'sent'
              )
            ORDER BY e."createdAt", e."id"
            FOR UPDATE OF e SKIP LOCKED LIMIT 1
          ) RETURNING *`;
        const job = rows[0];
        if (!job) break;
        await this.deliver(job, token);
      }
    } catch {
      this.logger.error(
        'Email outbox processing failed; the next poll will retry',
      );
    } finally {
      this.running = false;
    }
  }

  private async deliver(job: EmailOutbox, token: string) {
    const where = { id: job.id, leaseToken: token, status: 'processing' };
    const age = Date.now() - job.firstAttemptAt.getTime();
    if (age >= RETRY_WINDOW_MS || job.attempts > 8) {
      await this.finish(where, 'review', 'retry_window_exhausted');
      return;
    }
    let result: Awaited<ReturnType<EmailService['send']>>;
    let timeout: ReturnType<typeof setTimeout>;
    try {
      result = await Promise.race([
        this.emails.send(job.payload, job.eventKey),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('email_timeout')), 10000);
          timeout.unref();
        }),
      ]);
    } catch {
      await this.retry(job, where, 'transport_error');
      return;
    } finally {
      clearTimeout(timeout);
    }
    if (result.error) {
      const status = result.error.statusCode;
      if (
        status === 429 ||
        status >= 500 ||
        !status ||
        result.error.name === 'concurrent_idempotent_requests'
      ) {
        await this.retry(job, where, 'provider_transient');
      } else {
        await this.finish(where, 'review', 'provider_rejected');
      }
      return;
    }
    if (!result.data?.id) {
      await this.retry(job, where, 'missing_message_id');
      return;
    }
    await this.prisma.emailOutbox.updateMany({
      where,
      data: {
        status: 'sent',
        sentAt: new Date(),
        providerMessageId: result.data.id,
        leaseUntil: null,
        leaseToken: null,
        lastError: null,
      },
    });
    this.logger.log(`Email accepted: ${job.id}`);
  }

  private async retry(
    job: EmailOutbox,
    where: { id: string; leaseToken: string; status: string },
    code: string,
  ) {
    const delay = RETRY_DELAYS[job.attempts - 1];
    if (
      !delay ||
      Date.now() + delay * 1000 - job.firstAttemptAt.getTime() >=
        RETRY_WINDOW_MS
    ) {
      await this.finish(where, 'review', code);
      return;
    }
    await this.prisma.emailOutbox.updateMany({
      where,
      data: {
        status: 'pending',
        nextAttemptAt: new Date(Date.now() + delay * 1000),
        leaseUntil: null,
        leaseToken: null,
        lastError: code,
      },
    });
    this.logger.warn(`Email retry scheduled: ${job.id} (${code})`);
  }

  private async finish(
    where: { id: string; leaseToken: string; status: string },
    status: string,
    code: string,
  ) {
    await this.prisma.emailOutbox.updateMany({
      where,
      data: { status, lastError: code, leaseUntil: null, leaseToken: null },
    });
    this.logger.error(`Email requires review: ${where.id} (${code})`);
  }
}
