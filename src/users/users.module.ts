import { PasswordRecoveryService } from './auth/password-recovery.service';
import { PasswordRecoveryRateLimitGuard } from './auth/password-recovery-rate-limit.guard';
import { EmailModule } from 'src/email/email.module';
import { RegistrationRateLimitGuard } from './registration-rate-limit.guard';
import { UserAvatarService } from './user-avatar.service';
import { AccountDetailsUpdater } from './account-details-updater';
import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuthController } from './auth/auth.controller';
import { AuthProfilesModule } from './auth-profiles/auth-profiles.module';
import { SupabaseModule } from 'src/supabase/supabase.module';

@Module({
  imports: [EmailModule, AuthProfilesModule, SupabaseModule],
  controllers: [UsersController, AuthController],
  providers: [
    UsersService,
    PrismaService,
    AccountDetailsUpdater,
    UserAvatarService,
    RegistrationRateLimitGuard,
    PasswordRecoveryService,
    PasswordRecoveryRateLimitGuard,
  ],
  exports: [UsersService],
})
export class UsersModule {}
