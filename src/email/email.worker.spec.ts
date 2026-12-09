import { EmailWorker } from './email.worker';
const now = new Date('2026-12-09T12:00:00Z');
function setup(changes = {}) {
  const job = {
    id: 'job-1',
    eventKey: 'staff-registration/7',
    firstAttemptAt: now,
    attempts: 1,
    payload: { to: 'test@example.com' },
    ...changes,
  };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValueOnce([job]).mockResolvedValue([]),
    emailOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const emails = {
    enabled: true,
    send: jest
      .fn()
      .mockResolvedValue({ data: { id: 'resend-1' }, error: null }),
  };
  const worker = new EmailWorker(prisma as any, emails as any);
  return { job, prisma, emails, worker };
}
describe('email delivery worker', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
  });
  afterEach(() => jest.useRealTimers());
  it('sends claimed payloads using the stable key and records provider acceptance', async () => {
    const { worker, prisma, emails, job } = setup();
    await worker.tick();
    expect(emails.send).toHaveBeenCalledWith(job.payload, job.eventKey);
    expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: job.id,
          status: 'processing',
          leaseToken: expect.any(String),
        }),
        data: expect.objectContaining({
          status: 'sent',
          providerMessageId: 'resend-1',
        }),
      }),
    );
    expect(jest.getTimerCount()).toBe(0);
  });
  it.each([429, 503])(
    'reschedules transient HTTP %s without changing the payload',
    async (statusCode) => {
      const { worker, prisma, emails } = setup();
      emails.send.mockResolvedValue({
        data: null,
        error: { statusCode },
      } as any);
      await worker.tick();
      expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'pending',
            nextAttemptAt: new Date(now.getTime() + 60000),
            lastError: 'provider_transient',
          }),
        }),
      );
    },
  );
  it('marks permanent failures for review without retrying or exposing provider errors', async () => {
    const { worker, prisma, emails } = setup();
    emails.send.mockResolvedValue({
      data: null,
      error: { statusCode: 422, message: 'sensitive response' },
    } as any);
    await worker.tick();
    expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'review',
          lastError: 'provider_rejected',
        }),
      }),
    );
  });
  it('retries ambiguous transport failures with the same idempotency key', async () => {
    const { worker, prisma, emails, job } = setup();
    emails.send.mockRejectedValue(new Error('network'));
    await worker.tick();
    expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'pending',
          lastError: 'transport_error',
        }),
      }),
    );
    emails.send.mockResolvedValue({ data: { id: 'resend-1' }, error: null });
    prisma.$queryRaw.mockResolvedValueOnce([{ ...job, attempts: 2 }]);
    await worker.tick();
    expect(emails.send.mock.calls.map(([, key]) => key)).toEqual([
      job.eventKey,
      job.eventKey,
    ]);
  });
  it('bounds hung requests and schedules a retry', async () => {
    const { worker, prisma, emails } = setup();
    emails.send.mockImplementation(() => new Promise(() => {}));
    const tick = worker.tick();
    await jest.advanceTimersByTimeAsync(10001);
    await tick;
    expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'pending',
          lastError: 'transport_error',
        }),
      }),
    );
  });
  it('does not send after the safe idempotency window or attempt limit', async () => {
    for (const changes of [
      { firstAttemptAt: new Date(now.getTime() - 23 * 3600000) },
      { attempts: 9 },
    ]) {
      const { worker, prisma, emails } = setup(changes);
      await worker.tick();
      expect(emails.send).not.toHaveBeenCalled();
      expect(prisma.emailOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'review' }),
        }),
      );
    }
  });
  it('prevents overlapping polls in one process', async () => {
    const { worker, prisma, emails } = setup();
    let release: (value: any) => void;
    emails.send.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = worker.tick();
    await Promise.resolve();
    await worker.tick();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    release({ data: { id: 'resend-1' }, error: null });
    await first;
  });
  it('recovers on a later poll after a database failure and stops when disabled', async () => {
    const { worker, prisma, emails, job } = setup();
    prisma.$queryRaw
      .mockReset()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([job])
      .mockResolvedValue([]);
    await worker.tick();
    await worker.tick();
    expect(emails.send).toHaveBeenCalledTimes(1);
    emails.enabled = false;
    await worker.tick();
    expect(emails.send).toHaveBeenCalledTimes(1);
  });
});
