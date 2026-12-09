import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { EmailService } from './email.service';
import { EmailWorker } from './email.worker';

@Module({
  imports: [PrismaModule],
  providers: [EmailService, EmailWorker],
  exports: [EmailService],
})
export class EmailModule {}
