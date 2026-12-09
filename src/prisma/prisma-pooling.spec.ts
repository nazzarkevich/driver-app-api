import { Test } from '@nestjs/testing';
import { AppModule } from 'src/app.module';
import { UsersModule } from 'src/users/users.module';
import { EmailModule } from 'src/email/email.module';
import { PrismaModule } from './prisma.module';
import { PrismaService } from './prisma.service';

it('shares one database client across user requests, the email worker, and application modules', async () => {
  const createClient = jest.fn(() => ({ onModuleDestroy: jest.fn() }));
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useFactory({ factory: createClient })
    .compile();
  try {
    const shared = module
      .select(PrismaModule)
      .get(PrismaService, { strict: true });
    expect(module.select(UsersModule).get(PrismaService)).toBe(shared);
    expect(module.select(EmailModule).get(PrismaService)).toBe(shared);
    expect(createClient).toHaveBeenCalledTimes(1);
  } finally {
    await module.close();
  }
});
