import { BusinessAdminGuard } from 'src/guards/business-admin.guard';
import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
@Module({
  imports: [PrismaModule],
  controllers: [ReportsController],
  providers: [ReportsService, BusinessAdminGuard],
})
export class ReportsModule {}
