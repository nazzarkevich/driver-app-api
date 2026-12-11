import {
  Controller,
  Get,
  Query,
  DefaultValuePipe,
  ParseIntPipe,
  Param,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { AuditService } from './audit.service';
import {
  CurrentUser,
  UserRequestType,
} from '../users/decorators/current-user.decorator';
import { Permissions } from 'src/decorators/permissions.decorator';
import { Permission } from 'src/permissions/permissions';
import { resolveBusinessScope } from 'src/common/business-scope';
import { BadRequestException } from '@nestjs/common';

@ApiTags('Audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get('logs')
  @Permissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'Get audit logs' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'action', required: false })
  @ApiQuery({ name: 'entityType', required: false })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  async getAuditLogs(
    @CurrentUser() currentUser: UserRequestType,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('userId', new DefaultValuePipe(null)) userId?: string,
    @Query('action', new DefaultValuePipe(null)) action?: string,
    @Query('entityType', new DefaultValuePipe(null)) entityType?: string,
    @Query('startDate', new DefaultValuePipe(null)) startDate?: string,
    @Query('endDate', new DefaultValuePipe(null)) endDate?: string,
    @Query('businessId') businessId?: string,
  ) {
    const filters: any = {
      page: this.positiveInteger(page),
      limit: Math.min(this.positiveInteger(limit), 100),
      businessId: this.businessScope(currentUser, businessId),
    };

    if (userId !== undefined && userId !== null)
      filters.userId = this.positiveInteger(Number(userId));
    if (action) filters.action = action;
    if (entityType) filters.entityType = entityType;
    if (startDate) filters.startDate = this.validDate(startDate);
    if (endDate) filters.endDate = this.validDate(endDate);

    return this.auditService.getAuditLogs(filters);
  }

  @Get('logs/user/:userId')
  @Permissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'Get audit logs for specific user' })
  async getUserAuditLogs(
    @CurrentUser() currentUser: UserRequestType,
    @Param('userId', ParseIntPipe) userId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('businessId') businessId?: string,
  ) {
    const filters = {
      userId: this.positiveInteger(userId),
      page: this.positiveInteger(page),
      limit: Math.min(this.positiveInteger(limit), 100),
      businessId: this.businessScope(currentUser, businessId),
    };

    return this.auditService.getAuditLogs(filters);
  }

  @Get('stats')
  @Permissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'Get audit statistics' })
  async getAuditStats(
    @CurrentUser() currentUser: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    const logs = await this.auditService.getAuditLogs({
      businessId: this.businessScope(currentUser, businessId),
      limit: 1000,
    });

    const actionCounts = logs.data.reduce(
      (acc, log) => {
        acc[log.action] = (acc[log.action] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );

    const entityTypeCounts = logs.data.reduce(
      (acc, log) => {
        acc[log.entityType] = (acc[log.entityType] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );

    return {
      totalLogs: logs.pagination.total,
      actionCounts,
      entityTypeCounts,
      recentActivity: logs.data.slice(0, 10),
    };
  }

  private businessScope(user: UserRequestType, requested?: string): number {
    const id = resolveBusinessScope(user, requested);
    return this.positiveInteger(id);
  }

  private positiveInteger(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new BadRequestException('Expected a positive integer');
    }
    return value;
  }

  private validDate(value: string): Date {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      throw new BadRequestException('Invalid audit date');
    }
    return date;
  }
}
