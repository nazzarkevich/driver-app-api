import { ForbiddenException, Injectable } from '@nestjs/common';
import { sanitizeAuditMetadata } from './audit-metadata';
import { AuditAction } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UserRequestType } from '../users/decorators/current-user.decorator';

export interface AuditLogInput {
  userId?: number;
  action: AuditAction;
  entityType: string;
  entityId?: string;
  description: string;
  metadata?: any;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
  method?: string;
  endpoint?: string;
  requestId?: string;
  duration?: number;
  statusCode?: number;
  businessId?: number;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(input: AuditLogInput): Promise<void> {
    try {
      const businessId =
        input.businessId ??
        (input.userId ? await this.getUserBusinessId(input.userId) : undefined);
      if (
        (input.userId || businessId !== undefined) &&
        (!Number.isSafeInteger(businessId) || businessId < 1)
      ) {
        throw new Error('Audit business scope is required');
      }
      await this.prisma.auditLog.create({
        data: {
          userId: input.userId,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          description: input.description,
          metadata: sanitizeAuditMetadata(input.metadata),
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          sessionId: input.sessionId,
          method: input.method,
          endpoint: input.endpoint?.split('?')[0],
          requestId: input.requestId,
          duration: input.duration,
          statusCode: input.statusCode,
          businessId,
        },
      });
    } catch (error) {
      // Log error but don't throw to avoid breaking main functionality
      console.error('Failed to create audit log');
    }
  }

  async logUserAction(
    user: UserRequestType | null,
    action: AuditAction,
    entityType: string,
    entityId?: string,
    description?: string,
    metadata?: any,
  ): Promise<void> {
    await this.log({
      userId: user?.id,
      action,
      entityType,
      entityId,
      description: description || `${action.toLowerCase()} ${entityType}`,
      metadata,
      businessId: user?.id ? await this.getUserBusinessId(user.id) : undefined,
    });
  }

  async logSystemAction(
    action: AuditAction,
    entityType: string,
    entityId?: string,
    description?: string,
    metadata?: any,
  ): Promise<void> {
    await this.log({
      action,
      entityType,
      entityId,
      description:
        description || `System ${action.toLowerCase()} ${entityType}`,
      metadata,
    });
  }

  async getAuditLogs(filters: {
    userId?: number;
    action?: AuditAction;
    entityType?: string;
    businessId: number;
    startDate?: Date;
    endDate?: Date;
    page?: number;
    limit?: number;
  }) {
    const {
      userId,
      action,
      entityType,
      businessId,
      startDate,
      endDate,
      page = 1,
      limit = 50,
    } = filters;

    if (!Number.isSafeInteger(businessId) || businessId < 1) {
      throw new ForbiddenException('Audit business scope is required');
    }
    const where: any = { businessId };

    if (userId) where.userId = userId;
    if (action) where.action = action;
    if (entityType) where.entityType = entityType;
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = startDate;
      if (endDate) where.createdAt.lte = endDate;
    }

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              type: true,
            },
          },
          business: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      data: logs.map((log) => ({
        ...log,
        metadata: sanitizeAuditMetadata(log.metadata),
        endpoint: log.endpoint?.split('?')[0] ?? log.endpoint,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getParcelHistory(
    parcelId: number,
    businessId: number,
    page = 1,
    limit = 20,
  ) {
    const currentPage = Number.isInteger(page) && page > 0 ? page : 1;
    const pageSize = Math.min(Math.max(limit || 20, 1), 50);
    const where = {
      businessId,
      entityType: 'Parcel',
      entityId: String(parcelId),
      method: 'PARCEL_EVENT',
    };
    const [logs, totalCount] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: {
          user: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (currentPage - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    const pageCount = Math.ceil(totalCount / pageSize);
    const items = logs.map((log) => {
      const metadata = (log.metadata ?? {}) as Record<string, unknown>;
      return {
        id: log.id,
        eventType: metadata.eventType,
        createdAt: log.createdAt,
        actor: log.user,
        details: sanitizeAuditMetadata(metadata.details ?? {}),
      };
    });
    const missingCreationReason = (item: (typeof items)[number]) =>
      item.eventType === 'ParcelCreated' &&
      !(typeof item.details.reason === 'string' && item.details.reason.trim());
    if (items.some(missingCreationReason)) {
      // Later repricing must not rewrite the reason attributed to creation.
      const initialPrice = await this.prisma.parcelPrice.findFirst({
        where: { parcelId, parcel: { businessId } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          baseAmount: true,
          finalAmount: true,
          currency: true,
          changeReason: true,
          changedByUserId: true,
          createdAt: true,
        },
      });
      if (initialPrice?.changeReason?.trim()) {
        for (const [index, item] of items.entries()) {
          if (
            missingCreationReason(item) &&
            initialPrice.changedByUserId != null &&
            initialPrice.changedByUserId === logs[index].userId &&
            initialPrice.createdAt.getTime() <= item.createdAt.getTime()
          ) {
            item.details = {
              ...item.details,
              previousPrice: initialPrice.baseAmount.toString(),
              price: initialPrice.finalAmount.toString(),
              currency: initialPrice.currency,
              reason: initialPrice.changeReason.trim(),
            };
          }
        }
      }
    }

    return {
      items,
      currentPage,
      pageCount,
      totalCount,
      isFirstPage: currentPage <= 1,
      isLastPage: pageCount === 0 || currentPage >= pageCount,
      previousPage: currentPage > 1 ? currentPage - 1 : null,
      nextPage: currentPage < pageCount ? currentPage + 1 : null,
    };
  }

  private async getUserBusinessId(userId: number): Promise<number | undefined> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { businessId: true },
      });
      return user?.businessId;
    } catch {
      return undefined;
    }
  }
}
