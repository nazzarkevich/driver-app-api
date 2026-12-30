import { MembersController } from './members/members.controller';
import { MembersService } from './members/members.service';
import { BusinessesModule } from 'src/businesses/businesses.module';
import { CustomerPhonePortalController } from './auth/customer-phone-portal.controller';
import { CustomerPhonePortalService } from './auth/customer-phone-portal.service';
import { AuthRateLimitGuard } from './auth/auth-rate-limit.guard';
import { PasswordRecoveryService } from './auth/password-recovery.service';
import { PasswordRecoveryRateLimitGuard } from './auth/password-recovery-rate-limit.guard';
import { EmailModule } from 'src/email/email.module';
import { RegistrationRateLimitGuard } from './registration-rate-limit.guard';
import { UserAvatarService } from './user-avatar.service';
import { AccountDetailsUpdater } from './account-details-updater';
import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { PrismaModule } from 'src/prisma/prisma.module';
import { AuthController } from './auth/auth.controller';
import { AuthProfilesModule } from './auth-profiles/auth-profiles.module';
import { SupabaseModule } from 'src/supabase/supabase.module';

@Module({
  imports: [
    PrismaModule,
    EmailModule,
    AuthProfilesModule,
    SupabaseModule,
    BusinessesModule,
  ],
  controllers: [
    MembersController,
    UsersController,
    AuthController,
    CustomerPhonePortalController,
  ],
  providers: [
    MembersService,
    UsersService,
    CustomerPhonePortalService,
    AccountDetailsUpdater,
    UserAvatarService,
    RegistrationRateLimitGuard,
    AuthRateLimitGuard,
    PasswordRecoveryService,
    PasswordRecoveryRateLimitGuard,
  ],
  exports: [UsersService],
})
export class UsersModule {}
