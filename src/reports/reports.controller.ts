import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  UserRequestType,
} from 'src/users/decorators/current-user.decorator';
import { dashboardInteger } from 'src/common/management-scope';
import { resolveBusinessScope } from 'src/common/business-scope';
import { BusinessAdminGuard } from 'src/guards/business-admin.guard';
import { ReportsService } from './reports.service';
@ApiTags('Reports')
@Controller('reports')
@UseGuards(BusinessAdminGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}
  @Get('monthly')
  monthly(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('month') month?: string,
  ) {
    return this.reports.monthly(resolveBusinessScope(user, businessId), month);
  }
  @Get('monthly/journeys')
  journeys(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('month') month?: string,
    @Query('page') page?: string,
  ) {
    return this.reports.journeys(
      resolveBusinessScope(user, businessId),
      month,
      dashboardInteger(page, 1, 2147483647),
    );
  }
}
