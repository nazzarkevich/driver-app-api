import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { createPaginatedClient } from './prisma-client';
import { runtimeDatabaseUrl } from './database-url';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  readonly paginated: ReturnType<typeof createPaginatedClient>;

  constructor(private readonly configService: ConfigService) {
    const databaseUrl = runtimeDatabaseUrl(
      configService.get<string>('DATABASE_URL'),
    );
    const isPgBouncer = databaseUrl?.includes('pgbouncer=true');

    super({
      datasources: {
        db: {
          url: databaseUrl,
        },
      },
      log: [
        { level: 'error', emit: 'stdout' },
        { level: 'warn', emit: 'stdout' },
        { level: 'query', emit: 'event' },
      ],
      errorFormat: 'pretty',
    });

    this.paginated = createPaginatedClient(this);

    if (isPgBouncer)
      this.logger.log(
        'Transaction pooler compatibility enabled; pool limits use DATABASE_URL',
      );

    (this as any).$on('query', (e: any) => {
      if (e.duration > 1000) {
        this.logger.warn(`Slow query (${e.duration}ms): ${e.query}`);
      }
    });
  }

  async onModuleInit() {
    const databaseUrl = runtimeDatabaseUrl(
      this.configService.get<string>('DATABASE_URL'),
    );

    this.logger.log(`DATABASE_URL is ${databaseUrl ? 'SET' : 'NOT SET'}`);

    if (!databaseUrl) {
      this.logger.error(
        'DATABASE_URL is not defined in environment variables.',
      );

      throw new Error('DATABASE_URL is not defined.');
    }

    const poolConfig = this.extractPoolConfig(databaseUrl);
    this.logger.log(
      `📊 Connection Pool Configuration: ${JSON.stringify(poolConfig)}`,
    );

    try {
      this.logger.log('Attempting to connect to database...');

      await this.$connect();

      this.logger.log('✅ Database connected successfully');

      await this.$queryRaw`SELECT 1 as connection_test`;
      this.logger.log('✅ Database query test passed');
    } catch (error) {
      this.logger.error('❌ Database connection failed:', error.message);

      throw error;
    }
  }

  private extractPoolConfig(url: string): any {
    const urlParams = new URL(url);
    return {
      isPgBouncer: urlParams.searchParams.get('pgbouncer') === 'true',
      connectionLimit:
        urlParams.searchParams.get('connection_limit') ||
        'Prisma CPU-based default',
      poolTimeout:
        urlParams.searchParams.get('pool_timeout') || 'default (10s)',
      socketTimeout:
        urlParams.searchParams.get('socket_timeout') || 'unlimited',
      database: urlParams.pathname.replace('/', ''),
      host: urlParams.hostname,
      port: urlParams.port,
    };
  }

  async onModuleDestroy() {
    this.logger.log('Disconnecting from database...');

    await this.$disconnect();

    this.logger.log('Database disconnected');
  }
}
