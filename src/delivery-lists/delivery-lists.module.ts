import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { DeliveryListsService } from './delivery-lists.service';
import { DeliveryListsController } from './delivery-lists.controller';
import { DeliveryPdfService } from './delivery-pdf.service';
@Module({
  imports: [PrismaModule],
  controllers: [DeliveryListsController],
  providers: [DeliveryListsService, DeliveryPdfService],
})
export class DeliveryListsModule {}
