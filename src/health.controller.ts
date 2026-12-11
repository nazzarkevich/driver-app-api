import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from './decorators/public.decorator';
import { PrismaService } from './prisma/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async readiness() {
    let timeout: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Readiness timeout')),
            3000,
          );
        }),
      ]);
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    } finally {
      clearTimeout(timeout);
    }
  }
}
