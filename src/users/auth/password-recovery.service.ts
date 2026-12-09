import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthProvider } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import { EmailService } from 'src/email/email.service';
import { TokenStorageService } from 'src/auth/token-storage.service';
import { ForgotPasswordDto, ResetPasswordDto } from './password-recovery.dto';

@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger(PasswordRecoveryService.name);
  private readonly cooldowns = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly emails: EmailService,
    private readonly tokens: TokenStorageService,
  ) {}

  async requestReset({ email }: ForgotPasswordDto) {
    if (!this.emails.enabled)
      throw new ServiceUnavailableException({
        code: 'PASSWORD_RESET_UNAVAILABLE',
        message: 'Recovery email delivery unavailable',
      });
    const normalizedEmail = email.trim().toLowerCase();
    const key = createHash('sha256').update(normalizedEmail).digest('hex');
    const now = Date.now();
    for (const [entry, expiresAt] of this.cooldowns)
      if (expiresAt <= now) this.cooldowns.delete(entry);
    if (this.cooldowns.has(key) || this.cooldowns.size >= 10000)
      return { success: true };
    this.cooldowns.set(key, now + 60000);
    try {
      const profile = await this.prisma.authProfile.findFirst({
        where: {
          provider: AuthProvider.Supabase,
          email: { equals: normalizedEmail, mode: 'insensitive' },
          user: { isDeleted: false },
        },
      });
      if (!profile) return { success: true };
      const { data, error } =
        await this.supabase.client.auth.admin.generateLink({
          type: 'recovery',
          email: normalizedEmail,
        });
      if (
        error ||
        !data.properties?.hashed_token ||
        data.user?.id !== profile.providerId
      )
        throw new Error('recovery_generation_failed');
      await this.emails.sendPasswordRecovery(
        normalizedEmail,
        data.properties.hashed_token,
      );
    } catch {
      this.logger.error('Password recovery request could not be delivered');
    }
    return { success: true };
  }

  async resetPassword({ tokenHash, password }: ResetPasswordDto) {
    const client = this.supabase.createAuthClient();
    let verification: Awaited<ReturnType<typeof client.auth.verifyOtp>>;
    try {
      verification = await client.auth.verifyOtp({
        token_hash: tokenHash,
        type: 'recovery',
      });
    } catch {
      throw new ServiceUnavailableException({
        code: 'PASSWORD_RESET_UNAVAILABLE',
        message: 'Recovery verification unavailable',
      });
    }
    const { data, error } = verification;
    if (error || !data.session || !data.user) {
      if (error && (error.status >= 500 || error.status === 429))
        throw new ServiceUnavailableException({
          code: 'PASSWORD_RESET_UNAVAILABLE',
          message: 'Recovery verification unavailable',
        });
      throw new BadRequestException({
        code: 'PASSWORD_RESET_INVALID',
        message: 'Recovery link invalid or expired',
      });
    }
    try {
      const profile = await this.prisma.authProfile.findUnique({
        where: {
          provider_providerId: {
            provider: AuthProvider.Supabase,
            providerId: data.user.id,
          },
        },
        include: { user: true },
      });
      if (!profile || profile.user.isDeleted)
        throw new BadRequestException({
          code: 'PASSWORD_RESET_INVALID',
          message: 'Recovery link invalid or expired',
        });
      const result = await client.auth.updateUser({ password });
      if (result.error) {
        throw new BadRequestException({
          code:
            result.error.code === 'same_password'
              ? 'PASSWORD_RESET_SAME_PASSWORD'
              : 'PASSWORD_RESET_NEW_LINK_REQUIRED',
          message: 'Request a new recovery link',
        });
      }
      this.tokens.removeUserTokens(String(profile.userId));
      return { success: true };
    } catch (failure) {
      if (failure instanceof BadRequestException) throw failure;
      throw new ServiceUnavailableException({
        code: 'PASSWORD_RESET_NEW_LINK_REQUIRED',
        message: 'Request a new recovery link',
      });
    } finally {
      try {
        const result = await this.supabase.client.auth.admin.signOut(
          data.session.access_token,
          'global',
        );
        if (result.error)
          this.logger.error('Recovery session revocation requires review');
      } catch {
        this.logger.error('Recovery session revocation requires review');
      }
    }
  }
}
