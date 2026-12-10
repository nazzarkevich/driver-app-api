import { DeliveryListsModule } from 'src/delivery-lists/delivery-lists.module';
import { Module } from '@nestjs/common';

import { JourneysService } from './journeys.service';
import { PrismaModule } from 'src/prisma/prisma.module';
import { JourneysController } from './journeys.controller';
import { ParcelsModule } from 'src/parcels/parcels.module';
import { VehiclesModule } from 'src/vehicles/vehicles.module';
import { DriversModule } from 'src/profiles/drivers/drivers.module';
import { JourneyNumberService } from './services/journey-number.service';
import { JourneySummaryService } from './services/journey-summary.service';

@Module({
  imports: [
    PrismaModule,
    ParcelsModule,
    VehiclesModule,
    DriversModule,
    DeliveryListsModule,
  ],
  exports: [JourneysService],
  providers: [JourneysService, JourneyNumberService, JourneySummaryService],
  controllers: [JourneysController],
})
export class JourneysModule {}
