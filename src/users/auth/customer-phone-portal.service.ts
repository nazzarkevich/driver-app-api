import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AuthProvider,
  Prisma,
  UserType,
  type CustomerPhoneChallenge,
} from '@prisma/client';
import { isEmail } from 'class-validator';
import type { Session, User } from '@supabase/supabase-js';
import {
  constants,
  createHash,
  createHmac,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { Webhook } from 'standardwebhooks';
import { BusinessesService } from 'src/businesses/businesses.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import {
  customerPhoneMatchesSql,
  normalizeCustomerPhone,
} from './customer-phone';
import {
  customerRegistrationUnavailable,
  registerCustomerAccount,
} from './customer-registration';

const minute = 60_000;
const otpLifetime = 5 * minute;
const hookWindow = 20_000;
const rateWindow = 15 * minute;
const passwordMinimumLength = 12;
const passwordMaximumBytes = 72;
const channels = {
  GB: ['whatsapp', 'telegram', 'sms'],
  UA: ['whatsapp', 'viber', 'telegram', 'sms'],
};
const challengeIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const allowedChannels = (phone: string) =>
  channels[phone.startsWith('+44') ? 'GB' : 'UA'];
const preludeChannels = new Set([
  'rcs',
  'silent',
  'sms',
  'telegram',
  'viber',
  'voice',
  'whatsapp',
  'zalo',
]);
const preludeErrorCodes = new Set([
  'app_not_found',
  'blocked',
  'channel_not_enabled_in_region',
  'custom_code_not_allowed',
  'feature_gated',
  'impossible_code',
  'insufficient_balance',
  'internal',
  'invalid_api_key',
  'invalid_bearer_token',
  'invalid_callback_url',
  'invalid_custom_code',
  'invalid_line_type',
  'invalid_locale',
  'invalid_method',
  'invalid_phone_number',
  'invalid_request',
  'invalid_target_type',
  'missing_api_key',
  'network_not_allowed',
  'no_channels_available',
  'premature_retry',
  'rate_limited',
  'region_blocked_by_customer',
  'region_missing_registration',
  'spending_limit_exceeded',
  'suspended_account',
  'template_not_registered_in_country',
  'too_many_attempts',
  'unassigned_phone_number',
  'unsubscribed',
  'unsupported_country',
]);
const preludeErrorParams = new Set([
  'callback_url',
  'custom_code',
  'locale',
  'method',
  'options.callback_url',
  'options.custom_code',
  'options.locale',
  'options.method',
  'phone_number',
  'target',
  'target.type',
  'target.value',
]);
const preludeBlockReasons = new Set([
  'expired_signature',
  'in_block_list',
  'invalid_phone_line',
  'invalid_phone_number',
  'invalid_signature',
  'repeated_attempts',
  'suspicious',
]);

const serviceUnavailable = () =>
  new ServiceUnavailableException('Phone verification is unavailable');
const rejectedCode = () =>
  new UnauthorizedException({
    code: 'CUSTOMER_PHONE_CODE_INVALID',
    message: 'The code is incorrect or has expired',
  });
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export function portalMobile(country: unknown, phone: unknown) {
  if (
    (country !== 'GB' && country !== 'UA') ||
    typeof phone !== 'string' ||
    phone.length > 40
  )
    throw new BadRequestException('Enter a UK or Ukrainian mobile number');
  const normalized = normalizeCustomerPhone(
    country === 'GB' ? '+44' : '+380',
    phone,
  );
  const parsed = parsePhoneNumberFromString(normalized.e164);
  if (
    parsed?.country !== country ||
    !parsed.isValid() ||
    parsed.getType() !== 'MOBILE'
  )
    throw new BadRequestException('Enter a UK or Ukrainian mobile number');
  return normalized;
}

function verifiedMobile(value: string) {
  const phone = value?.startsWith('+') ? value : '+' + value;
  return portalMobile(phone.startsWith('+44') ? 'GB' : 'UA', phone);
}

@Injectable()
export class CustomerPhonePortalService {
  private readonly logger = new Logger(CustomerPhonePortalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly businesses: BusinessesService,
  ) {}

  private configuration() {
    const secret = process.env.CUSTOMER_PHONE_SMS_HOOK_SECRET?.replace(
      /^v1,whsec_/,
      '',
    );
    const preludeToken = process.env.CUSTOMER_PHONE_PRELUDE_TOKEN;
    if (!secret || !preludeToken) throw serviceUnavailable();
    return { secret, preludeToken };
  }

  private codeDigest(challengeId: string, code: string) {
    return createHmac(
      'sha256',
      Buffer.from(this.configuration().secret, 'base64'),
    )
      .update(challengeId + ':' + code)
      .digest();
  }

  private async lock(tx: Prisma.TransactionClient, key: string) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 1))::text`;
  }

  private async rateLimit(
    tx: Prisma.TransactionClient,
    action: 'send' | 'verify' | 'password',
    phone: string,
    ip: string,
    now: Date,
  ) {
    const limits = action === 'send' ? [5, 25] : [10, 60];
    const keys = [
      action + ':phone:' + digest(phone),
      action + ':ip:' + digest(ip),
    ];
    for (const [index, key] of keys.entries()) {
      await this.lock(tx, key);
      const count = await tx.customerPhoneRateEvent.count({
        where: { key, createdAt: { gt: new Date(now.getTime() - rateWindow) } },
      });
      if (count >= limits[index])
        throw new HttpException('Too many attempts', 429);
    }
    await tx.customerPhoneRateEvent.createMany({
      data: keys.map((key) => ({ key, createdAt: now })),
    });
  }

  async signInWithPassword(
    country: unknown,
    input: unknown,
    password: unknown,
    ip: string,
  ) {
    const phone = portalMobile(country, input);
    const invalidCredentials = () =>
      new UnauthorizedException('The phone number or password is incorrect');
    if (
      typeof password !== 'string' ||
      !password ||
      Buffer.byteLength(password) > passwordMaximumBytes
    )
      throw invalidCredentials();

    await this.prisma.$transaction((tx) =>
      this.rateLimit(tx, 'password', phone.e164, ip, new Date()),
    );

    const { data, error } = await this.supabase
      .createAuthClient()
      .auth.signInWithPassword({
        phone: phone.e164,
        password,
      });
    if (error?.status === 429)
      throw new HttpException('Too many attempts', 429);
    if (error?.status >= 500) throw serviceUnavailable();
    if (
      error ||
      !data.user?.phone_confirmed_at ||
      !data.session ||
      verifiedMobile(data.user.phone).e164 !== phone.e164
    )
      throw invalidCredentials();
    return {
      user: await this.linkedAccount(data.user.id),
      session: data.session,
    };
  }

  async start(country: unknown, input: unknown, ip: string) {
    this.configuration();
    const phone = portalMobile(country, input);
    const challenge = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, 'challenge:' + phone.e164);
      const now = new Date();
      const recent = await tx.customerPhoneChallenge.findFirst({
        where: {
          phone: phone.e164,
          createdAt: { gt: new Date(now.getTime() - minute) },
        },
        select: { id: true },
      });
      if (recent)
        throw new HttpException('Wait before requesting another code', 429);
      await this.rateLimit(tx, 'send', phone.e164, ip, now);
      await tx.customerPhoneChallenge.updateMany({
        where: { phone: phone.e164, consumedAt: null },
        data: { consumedAt: now, codeDigest: null },
      });
      return tx.customerPhoneChallenge.create({
        data: {
          phone: phone.e164,
          createdAt: now,
          expiresAt: new Date(now.getTime() + otpLifetime),
        },
      });
    });

    let deliveryTracking = false;
    try {
      const { error } = await this.supabase
        .createAuthClient()
        .auth.signInWithOtp({
          phone: phone.e164,
          options: { shouldCreateUser: true, channel: 'sms' },
        });
      if (error) throw serviceUnavailable();
      const sent = await this.prisma.customerPhoneChallenge.findUnique({
        where: { id: challenge.id },
        select: { deliveredAt: true, preludeRequestId: true },
      });
      if (!sent?.deliveredAt) throw serviceUnavailable();
      deliveryTracking = !!sent.preludeRequestId;
    } catch {
      this.logger.warn('Customer phone send failed');
      throw serviceUnavailable();
    }

    this.logger.log('Customer phone send accepted');
    return {
      challengeId: challenge.id,
      deliveryTracking,
      maskedPhone: phone.countryCode + ' •••• ' + phone.number.slice(-4),
      expiresIn: otpLifetime / 1000,
      resendAfter: minute / 1000,
    };
  }

  async sendHook(
    raw: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ) {
    const { secret, preludeToken } = this.configuration();
    const webhookId = headers['webhook-id'];
    const timestamp = headers['webhook-timestamp'];
    const signature = headers['webhook-signature'];
    if (
      !raw ||
      typeof webhookId !== 'string' ||
      typeof timestamp !== 'string' ||
      typeof signature !== 'string'
    )
      throw new UnauthorizedException();
    let payload: {
      user?: { id?: string; phone?: string };
      sms?: { otp?: string };
    };
    try {
      payload = new Webhook(secret).verify(raw, {
        'webhook-id': webhookId,
        'webhook-timestamp': timestamp,
        'webhook-signature': signature,
      }) as typeof payload;
    } catch {
      throw new UnauthorizedException();
    }
    const identityId = payload?.user?.id;
    const otp = payload?.sms?.otp;
    if (
      typeof identityId !== 'string' ||
      typeof otp !== 'string' ||
      !/^\d{6}$/.test(otp)
    )
      throw new BadRequestException('Invalid SMS hook payload');
    const phone = verifiedMobile(payload.user.phone);
    const auth = await this.prisma.authProfile.findUnique({
      where: {
        provider_providerId: {
          provider: AuthProvider.Supabase,
          providerId: identityId,
        },
      },
      include: { user: true },
    });
    if (
      auth &&
      (auth.user.type !== UserType.Customer ||
        auth.user.isAdmin ||
        auth.user.isSuperAdmin)
    )
      throw new ForbiddenException();

    const challenge = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, 'challenge:' + phone.e164);
      if (await tx.customerPhoneChallenge.findUnique({ where: { webhookId } }))
        throw new ForbiddenException();
      const pending = await tx.customerPhoneChallenge.findFirst({
        where: {
          phone: phone.e164,
          webhookId: null,
          consumedAt: null,
          createdAt: { gt: new Date(Date.now() - hookWindow) },
        },
      });
      if (!pending) throw new ForbiddenException();
      await tx.customerPhoneChallenge.update({
        where: { id: pending.id },
        data: {
          webhookId,
          identityId,
          codeDigest: this.codeDigest(pending.id, otp).toString('hex'),
        },
      });
      return pending;
    });

    const callbackUrl = process.env.CUSTOMER_PHONE_PRELUDE_WEBHOOK_PUBLIC_KEY
      ? process.env.CUSTOMER_PHONE_PRELUDE_CALLBACK_URL
      : undefined;
    const signal = AbortSignal.timeout(3500);
    const country = phone.countryCode === '+44' ? 'GB' : 'UA';
    let response: Response;
    let result: {
      status?: string;
      code?: string;
      param?: string;
      reason?: string;
      request_id?: string;
      channels?: string[];
    };
    try {
      response = await fetch('https://api.prelude.dev/v2/verification', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + preludeToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target: { type: 'phone_number', value: phone.e164 },
          options: {
            custom_code: otp,
            locale: 'uk',
            method: 'message',
            callback_url: callbackUrl,
          },
        }),
        signal,
      });
      result = await response.json();
    } catch {
      this.failPreludeDelivery({
        country,
        reason: signal.aborted
          ? 'timeout'
          : response
            ? 'invalid_response'
            : 'network_error',
        httpStatus: response?.status,
      });
    }

    const httpStatus = response.status;
    const requestId =
      typeof result?.request_id === 'string' &&
      challengeIdPattern.test(result.request_id)
        ? result.request_id
        : undefined;
    if (!response.ok) {
      this.failPreludeDelivery({
        country,
        httpStatus,
        requestId,
        reason: preludeErrorCodes.has(result?.code)
          ? result.code
          : 'http_error',
        ...(preludeErrorParams.has(result?.param) && {
          providerParam: result.param,
        }),
      });
    }
    if (!['success', 'retry', 'challenged'].includes(result?.status)) {
      const status = ['blocked', 'shadow_blocked'].includes(result?.status)
        ? result.status
        : 'unexpected_status';
      this.failPreludeDelivery({
        country,
        httpStatus,
        requestId,
        reason: status,
        blockReason: preludeBlockReasons.has(result?.reason)
          ? result.reason
          : undefined,
      });
    }
    const unexpectedChannels = Array.isArray(result.channels)
      ? result.channels.filter(
          (channel) => !allowedChannels(phone.e164).includes(channel),
        )
      : [];
    if (unexpectedChannels.length) {
      this.failPreludeDelivery({
        country,
        httpStatus,
        requestId,
        reason: 'unexpected_channels',
        channels: [
          ...new Set(
            unexpectedChannels.map((channel) =>
              preludeChannels.has(channel) ? channel : 'unknown',
            ),
          ),
        ],
      });
    }
    const preludeRequestId =
      callbackUrl && typeof result.request_id === 'string'
        ? result.request_id
        : null;
    await this.prisma.customerPhoneChallenge.update({
      where: { id: challenge.id },
      data: { deliveredAt: new Date(), preludeRequestId },
    });
    return {};
  }

  private failPreludeDelivery(details: {
    country: 'GB' | 'UA';
    reason: string;
    httpStatus?: number;
    requestId?: string;
    blockReason?: string;
    providerParam?: string;
    channels?: string[];
  }): never {
    this.logger.warn({
      event: 'Prelude customer phone delivery request failed',
      ...details,
    });
    throw serviceUnavailable();
  }

  async deliveryStatus(id: unknown) {
    if (typeof id !== 'string' || !challengeIdPattern.test(id))
      throw new BadRequestException('A valid challenge ID is required');
    const challenge = await this.prisma.customerPhoneChallenge.findFirst({
      where: { id, consumedAt: null, expiresAt: { gt: new Date() } },
      select: { phone: true, preludeRequestId: true },
    });
    if (!challenge?.preludeRequestId) return { channel: null };
    const attempt = await this.prisma.customerPhoneDeliveryAttempt.findUnique({
      where: { requestId: challenge.preludeRequestId },
      select: { channel: true },
    });
    return {
      channel:
        attempt && allowedChannels(challenge.phone).includes(attempt.channel)
          ? attempt.channel
          : null,
    };
  }

  async recordDeliveryAttempt(raw: Buffer, header: string | undefined) {
    const publicKey = process.env.CUSTOMER_PHONE_PRELUDE_WEBHOOK_PUBLIC_KEY;
    const prefix = 'rsassa-pss-sha256=';
    if (!publicKey || !raw || !header?.startsWith(prefix))
      throw new UnauthorizedException();
    let valid = false;
    try {
      valid = verifySignature(
        'sha256',
        raw,
        {
          key: publicKey.replace(/\\n/g, '\n'),
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_AUTO,
        },
        Buffer.from(header.slice(prefix.length), 'base64url'),
      );
    } catch {
      throw new UnauthorizedException();
    }
    if (!valid) throw new UnauthorizedException();

    const event = JSON.parse(raw.toString('utf8'));
    if (event?.type !== 'verify.attempt') return;
    const attempt = event.payload;
    if (
      typeof attempt?.request_id !== 'string' ||
      !attempt.request_id ||
      attempt.request_id.length > 128 ||
      typeof attempt.time !== 'string' ||
      typeof attempt.target?.value !== 'string' ||
      attempt.target.type !== 'phone_number'
    )
      return;
    const phone = attempt.target.value;
    if (
      !/^\+(44[0-9]{10}|380[0-9]{9})$/.test(phone) ||
      !allowedChannels(phone).includes(attempt.channel)
    )
      return;
    const time = Date.parse(attempt.time);
    if (!Number.isFinite(time) || time < Date.now() - 24 * 60 * minute) return;

    // A fallback can arrive before an older attempt, or before the send response.
    await this.prisma.$executeRaw`
      INSERT INTO "CustomerPhoneDeliveryAttempt" ("requestId", "channel", "attemptedAt")
      VALUES (${attempt.request_id}, ${attempt.channel}, ${new Date(time)})
      ON CONFLICT ("requestId") DO UPDATE
      SET "channel" = EXCLUDED."channel", "attemptedAt" = EXCLUDED."attemptedAt"
      WHERE "CustomerPhoneDeliveryAttempt"."attemptedAt" < EXCLUDED."attemptedAt"
    `;
  }

  async verify(id: unknown, code: unknown, ip: string) {
    if (
      typeof id !== 'string' ||
      !challengeIdPattern.test(id) ||
      typeof code !== 'string' ||
      !/^\d{6}$/.test(code)
    )
      throw new BadRequestException(
        'Enter a six-digit code and a valid challenge ID',
      );

    const challenge = await this.prisma.customerPhoneChallenge.findUnique({
      where: { id },
    });
    const reserved = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.rateLimit(
        tx,
        'verify',
        challenge?.phone ?? 'unknown',
        ip,
        now,
      );
      if (
        !challenge?.codeDigest ||
        !challenge.deliveredAt ||
        !timingSafeEqual(
          Buffer.from(challenge.codeDigest, 'hex'),
          this.codeDigest(challenge.id, code),
        )
      )
        return false;
      const claim = await tx.customerPhoneChallenge.updateMany({
        where: { id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now, codeDigest: null },
      });
      return claim.count === 1;
    });
    if (!reserved) throw rejectedCode();
    const { data, error } = await this.supabase
      .createAuthClient()
      .auth.verifyOtp({
        phone: challenge.phone,
        token: code,
        type: 'sms',
      });
    if (
      error ||
      !data.user?.phone_confirmed_at ||
      !data.session ||
      data.user.id !== challenge.identityId
    )
      throw rejectedCode();
    const phone = verifiedMobile(data.user.phone);
    if (phone.e164 !== challenge.phone) throw rejectedCode();
    const businessId = await this.businesses.getDefaultBusinessId();
    const user = await registerCustomerAccount(
      this.prisma,
      {},
      data.user.id,
      businessId,
      phone,
      this.verifiedEmail(data.user),
      { challengeCreatedAt: challenge.createdAt, lookupOnly: true },
    );
    await this.prisma.customerPhoneChallenge.update({
      where: { id },
      data: {
        enrollmentDigest: digest(data.session.access_token),
        enrollmentUntil: new Date(Date.now() + 10 * minute),
      },
    });
    if (user) await this.fillSupabaseDisplayName(data.user, user);
    this.logger.log('Customer phone code verified');
    return { user, session: data.session, canSetPassword: !data.user.email };
  }

  async enroll(
    access: string,
    firstName: unknown,
    lastName: unknown,
    email: unknown,
    password: unknown,
    refreshToken: string,
  ) {
    if (
      typeof firstName !== 'string' ||
      typeof lastName !== 'string' ||
      !firstName.trim() ||
      !lastName.trim() ||
      firstName.length > 80 ||
      lastName.length > 80
    )
      throw new BadRequestException('First and last names are required');
    if (email !== undefined && typeof email !== 'string')
      throw new BadRequestException('Enter a valid contact email address');
    const contactEmail =
      typeof email === 'string' ? email.trim().toLowerCase() : undefined;
    if (contactEmail && (contactEmail.length > 254 || !isEmail(contactEmail)))
      throw new BadRequestException('Enter a valid contact email address');
    if (
      typeof password !== 'string' ||
      !password ||
      Buffer.byteLength(password) > passwordMaximumBytes
    )
      throw new BadRequestException('A password is required');
    const { challenge, identity, phone } =
      await this.requireRecentPhoneCode(access);
    if (!identity.email) this.validateNewPassword(password);
    const businessId = await this.businesses.getDefaultBusinessId();
    const { user, session } = await this.consumePhoneProof(
      challenge,
      async () => {
        let session: Session;
        if (identity.email) {
          const result = await this.supabase
            .createAuthClient()
            .auth.signInWithPassword({
              phone: phone.e164,
              password,
            });
          if (result.error?.status === 429)
            throw new HttpException('Too many attempts', 429);
          if (result.error?.status >= 500) throw serviceUnavailable();
          if (
            result.error ||
            result.data.user?.id !== identity.id ||
            !result.data.session
          )
            throw new UnauthorizedException(
              'The account password is incorrect',
            );
          session = result.data.session;
        } else {
          session = await this.updatePhonePassword(
            access,
            refreshToken,
            identity,
            password,
            true,
          );
        }

        const user = await registerCustomerAccount(
          this.prisma,
          { firstName, lastName, contactEmail },
          identity.id,
          businessId,
          phone,
          this.verifiedEmail(identity),
          { challengeCreatedAt: challenge.createdAt, lookupOnly: false },
        );
        return { user, session };
      },
    );
    await this.fillSupabaseDisplayName(identity, user);
    return { user, session };
  }

  async setPassword(access: string, password: unknown, refreshToken: string) {
    this.validateNewPassword(password);
    const { challenge, identity } = await this.requireRecentPhoneCode(access);
    if (identity.email)
      throw new ForbiddenException('Use the existing account password');
    await this.linkedAccount(identity.id);
    return this.consumePhoneProof(challenge, () =>
      this.updatePhonePassword(access, refreshToken, identity, password),
    );
  }

  private validateNewPassword(password: unknown): asserts password is string {
    if (
      typeof password !== 'string' ||
      password.trim().length < passwordMinimumLength ||
      Buffer.byteLength(password) > passwordMaximumBytes
    )
      throw new BadRequestException(
        'Choose a password of at least 12 characters and at most 72 bytes',
      );
  }

  private async updatePhonePassword(
    access: string,
    refreshToken: string,
    identity: User,
    password: string,
    allowSamePassword = false,
  ) {
    if (!refreshToken) throw rejectedCode();
    const client = this.supabase.createAuthClient();
    const { data, error } = await client.auth.setSession({
      access_token: access,
      refresh_token: refreshToken,
    });
    if (
      error ||
      data.user?.id !== identity.id ||
      !data.session ||
      data.session.access_token !== access
    )
      throw rejectedCode();

    const changed = await client.auth.updateUser({ password });
    if (changed.error?.code === 'same_password' && allowSamePassword)
      return data.session;
    if (
      changed.error?.code === 'weak_password' ||
      changed.error?.code === 'same_password'
    )
      throw new BadRequestException(
        'Choose a different password that meets the password requirements',
      );
    if (changed.error) throw serviceUnavailable();
    return data.session;
  }

  private async consumePhoneProof<T>(
    challenge: CustomerPhoneChallenge,
    operation: () => Promise<T>,
  ) {
    const enrollmentUntil = challenge.enrollmentUntil;
    const proof = {
      id: challenge.id,
      enrollmentDigest: challenge.enrollmentDigest,
    };
    const claimed = await this.prisma.customerPhoneChallenge.updateMany({
      where: { ...proof, enrollmentUntil: { gt: new Date() } },
      data: { enrollmentUntil: null },
    });
    if (claimed.count !== 1) throw rejectedCode();

    try {
      return await operation();
    } catch (error) {
      // A concurrent sign-out clears enrollmentDigest and prevents restoration.
      await this.prisma.customerPhoneChallenge.updateMany({
        where: { ...proof, enrollmentUntil: null },
        data: { enrollmentUntil },
      });
      if (error instanceof HttpException) throw error;
      throw serviceUnavailable();
    }
  }

  private async requireRecentPhoneCode(access: string) {
    if (!access) throw rejectedCode();
    const challenge = await this.prisma.customerPhoneChallenge.findUnique({
      where: { enrollmentDigest: digest(access) },
    });
    if (!challenge?.enrollmentUntil || challenge.enrollmentUntil <= new Date())
      throw rejectedCode();
    const { data, error } = await this.supabase.client.auth.getUser(access);
    if (
      error ||
      data.user?.id !== challenge.identityId ||
      !data.user?.phone_confirmed_at
    )
      throw rejectedCode();
    const phone = verifiedMobile(data.user.phone);
    if (phone.e164 !== challenge.phone) throw rejectedCode();
    return { challenge, identity: data.user, phone };
  }

  private async fillSupabaseDisplayName(
    identity: User,
    customer: { firstName?: string | null; lastName?: string | null },
  ) {
    const current = identity.user_metadata?.display_name;
    if (typeof current === 'string' && current.trim()) return;
    const displayName = [customer.firstName?.trim(), customer.lastName?.trim()]
      .filter(Boolean)
      .join(' ');
    if (!displayName) return;

    // The application transaction owns the profile. A metadata failure can be
    // retried at the customer's next verified phone sign-in.
    try {
      const { error } = await this.supabase.client.auth.admin.updateUserById(
        identity.id,
        { user_metadata: { display_name: displayName } },
      );
      if (!error) return;
    } catch {
      // Keep the completed enrollment or sign-in usable.
    }
    this.logger.warn(
      'Customer phone display name could not be set in Supabase',
    );
  }

  private verifiedEmail(user: User) {
    return user.email_confirmed_at
      ? user.email?.trim().toLowerCase() || null
      : null;
  }

  private async portalAccount(identityId: string) {
    const businessId = await this.businesses.getDefaultBusinessId();
    const user = await this.prisma.user.findFirst({
      where: {
        businessId,
        business: { isActive: true, isDeleted: false },
        type: UserType.Customer,
        isAdmin: false,
        isSuperAdmin: false,
        isDeleted: false,
        isBlocked: false,
        customerProfile: { businessId, isActive: true, isDeleted: false },
        authProfiles: {
          some: { provider: AuthProvider.Supabase, providerId: identityId },
        },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        businessId: true,
        customerProfileId: true,
      },
    });
    if (!user)
      throw new UnauthorizedException('An active customer account is required');
    return user;
  }

  private async linkedAccount(identityId: string) {
    const { id, firstName, lastName } = await this.portalAccount(identityId);
    return { id, firstName, lastName };
  }

  async session(access: string) {
    const { id, firstName, lastName } = await this.memberSession(access);
    return { id, firstName, lastName };
  }

  async memberSession(access: string) {
    if (!access) throw new UnauthorizedException();
    const { data, error } = await this.supabase.client.auth.getUser(access);
    if (error || !data.user) throw new UnauthorizedException();
    return this.portalAccount(data.user.id);
  }

  async refresh(refreshToken: string) {
    if (!refreshToken) throw new UnauthorizedException();
    const { data, error } = await this.supabase
      .createAuthClient()
      .auth.refreshSession({
        refresh_token: refreshToken,
      });
    if (error || !data.user || !data.session) throw new UnauthorizedException();
    return {
      user: await this.linkedAccount(data.user.id),
      session: data.session,
    };
  }

  async signOut(access: string, refreshToken: string) {
    let session: Session | null = null;
    if (refreshToken) {
      const refreshed = await this.supabase
        .createAuthClient()
        .auth.refreshSession({
          refresh_token: refreshToken,
        });
      session = refreshed.data.session;
    }
    const token = session?.access_token || access;
    if (token) {
      const { error } = await this.supabase.client.auth.admin.signOut(
        token,
        'local',
      );
      if (error && error.status !== 401 && error.status !== 403)
        throw serviceUnavailable();
    }
    if (access) {
      await this.prisma.customerPhoneChallenge.updateMany({
        where: { enrollmentDigest: digest(access) },
        data: { enrollmentDigest: null, enrollmentUntil: null },
      });
    }
  }

  async approveLink(
    profileId: number,
    country: unknown,
    input: unknown,
    approver: number,
    reason: unknown,
  ) {
    const phone = portalMobile(country, input);
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500)
      throw new BadRequestException('An approval reason is required');
    const businessId = await this.businesses.getDefaultBusinessId();
    await this.prisma.$transaction(async (tx) => {
      const matches = await tx.$queryRaw<{ id: number }[]>(
        customerPhoneMatchesSql(phone, businessId),
      );
      if (matches.length !== 1 || matches[0].id !== profileId)
        throw customerRegistrationUnavailable();
      const profile = await tx.customerProfile.findFirst({
        where: {
          id: profileId,
          businessId,
          isActive: true,
          isDeleted: false,
          user: null,
          business: { isActive: true },
          OR: [
            { parcelsSent: { some: {} } },
            { parcelsReceived: { some: {} } },
          ],
        },
        select: { id: true },
      });
      if (!profile) throw customerRegistrationUnavailable();
      const approvedAt = new Date();
      const data = {
        phone: phone.e164,
        approvedAt,
        expiresAt: new Date(approvedAt.getTime() + 24 * 60 * minute),
      };
      await tx.customerPhoneLinkApproval.upsert({
        where: { customerProfileId: profileId },
        create: { customerProfileId: profileId, ...data },
        update: data,
      });
      await tx.auditLog.create({
        data: {
          action: 'APPROVE',
          entityType: 'CustomerProfile',
          entityId: String(profileId),
          description: 'Phone account link approved by support',
          metadata: { reason: reason.trim(), lastFour: phone.number.slice(-4) },
          userId: approver,
          businessId,
        },
      });
    });
  }
}
