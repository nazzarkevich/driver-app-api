import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  UserRequestType,
} from 'src/users/decorators/current-user.decorator';
import {
  dashboardBusiness,
  dashboardInteger,
} from 'src/common/management-scope';
import { DashboardReportingService } from './dashboard-reporting.service';
import { DashboardService } from './dashboard.service';

export {
  dashboardBusiness,
  dashboardInteger,
} from 'src/common/management-scope';
@ApiTags('Management dashboard')
@Controller('dashboard/management')
export class DashboardController {
  constructor(
    private readonly service: DashboardService,
    private readonly reporting: DashboardReportingService,
  ) {}
  @Get('overview')
  overview(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('page') page?: string,
  ) {
    return this.reporting.overview(
      dashboardBusiness(user, businessId),
      dashboardInteger(page, 1, 2147483647),
    );
  }
  @Get('current-journeys')
  currentJourneys(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('page') page?: string,
  ) {
    return this.reporting.currentJourneys(
      dashboardBusiness(user, businessId),
      dashboardInteger(page, 1, 2147483647),
    );
  }
  @Get('monthly')
  monthly(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('month') month?: string,
  ) {
    return this.reporting.monthly(dashboardBusiness(user, businessId), month);
  }

  @Get('summary')
  summary(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    return this.service.summary(dashboardBusiness(user, businessId));
  }
  @Get('journeys')
  journeys(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('state') state?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const business = dashboardBusiness(user, businessId);
    if (state !== 'current' && state !== 'completed')
      throw new BadRequestException('Invalid journey state');
    return this.service.journeys(
      business,
      state,
      dashboardInteger(page, 1, 2147483647),
      dashboardInteger(limit, state === 'current' ? 12 : 5, 25),
    );
  }
  @Get('journeys/:id/collections')
  collections(
    @CurrentUser() user: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const business = dashboardBusiness(user, businessId);
    if (id <= 0) throw new BadRequestException('Invalid journey ID');
    return this.service.collections(
      business,
      id,
      dashboardInteger(page, 1, 2147483647),
      dashboardInteger(limit, 7, 31),
    );
  }
}
