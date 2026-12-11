import { ReportsModule } from './reports/reports.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AppService } from './app.service';
import { SupabaseAuthGuard } from './guards/supabase-auth.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { AppController } from './app.controller';
import { HealthController } from './health.controller';
import { UsersModule } from './users/users.module';
import { PrismaModule } from './prisma/prisma.module';
import { UserInterceptor } from './users/interceptor/user.interceptor';
import { DriversModule } from './profiles/drivers/drivers.module';
import { CustomersModule } from './profiles/customers/customers.module';
import { CouriersModule } from './profiles/couriers/couriers.module';
import { BusinessesModule } from './businesses/businesses.module';
import { VehiclesModule } from './vehicles/vehicles.module';
import { ParcelsModule } from './parcels/parcels.module';
import { JourneysModule } from './journeys/journeys.module';
import { CountriesModule } from './countries/countries.module';
import { AddressesModule } from './addresses/addresses.module';
import { CourierJourneysService } from './courier-journeys/courier-journeys.service';
import { CourierJourneysModule } from './courier-journeys/courier-journeys.module';
import { SupabaseModule } from './supabase/supabase.module';
import { AuditModule } from './audit/audit.module';
import { AuditInterceptor } from './audit/audit.interceptor';
import { AuthModule } from './auth/auth.module';
import { TariffsModule } from './tariffs/tariffs.module';
import { CarriersModule } from './carriers/carriers.module';
import { PickupRequestsModule } from './pickup-requests/pickup-requests.module';
import { NovaPostModule } from './nova-post/nova-post.module';
import { AddressSearchModule } from './address-search/address-search.module';
import { TariffGroupsModule } from './tariff-groups/tariff-groups.module';

/*
  - Extend courier service and controller ✅
  - Create Journey module/service/controller ✅
  - Create Country module/service/controller ✅
  - Create CourierJourney module/service/controller ✅
  - Add UA and UK address tables ✅
  - Extend Parcel schema with addresses UA and UK ✅
  - Create Address module/service/controller ✅
  - Add seed script for Prisma ✅
  - Script that creates first super user with default password
  
  - Investigate if we need controller for ConnectedParcel
  - Investigate Audit table to store all the actions
  - Roles and Permissions
  - Add error explanation to the DTO files

  Other:
  - Swagger ✅
  - Pagination (https://nodeteam.medium.com/nest-js-prisma-pagination-b776592f1867) ✅
  - Add default sorting for lists (https://www.prisma.io/docs/orm/prisma-client/queries/filtering-and-sorting)

  - Auth0 (reset pass logic)
  - Email service
  - SMS service (https://nodeteam.medium.com/nest-js-providers-twilio-e277ed924465)
  - Viber/Whatsapp
  - QRCode service

  Customer app:
  - Registration with UK number and sms

  Docs:
    Repository pattern:
     - https://github.com/prisma/prisma/issues/5273
     - https://github.com/johannesschobel/nest-prisma-crud

*/

// ✅ Action logs implemented with AuditModule, AuditService, and AuditInterceptor

@Module({
  imports: [
    DashboardModule,
    ReportsModule,
    ConfigModule.forRoot({
      isGlobal: true, // Makes ConfigService available everywhere
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    DriversModule,
    CustomersModule,
    CouriersModule,
    BusinessesModule,
    VehiclesModule,
    ParcelsModule,
    JourneysModule,
    CountriesModule,
    AddressesModule,
    CourierJourneysModule,
    SupabaseModule,
    AuditModule,
    TariffsModule,
    TariffGroupsModule,
    CarriersModule,
    PickupRequestsModule,
    NovaPostModule,
    AddressSearchModule,
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    {
      provide: APP_INTERCEPTOR,
      useClass: UserInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: SupabaseAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    CourierJourneysService,
    Logger,
  ],
})
export class AppModule {}
