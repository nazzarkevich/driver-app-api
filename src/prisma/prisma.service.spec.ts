import { ConfigService } from '@nestjs/config';
import { PrismaService } from './prisma.service';

function setup(
  url: string | undefined = 'postgresql://test:test@127.0.0.1:5432/test',
) {
  const service = new PrismaService({
    get: () => url,
  } as unknown as ConfigService);
  const connect = jest.spyOn(service, '$connect').mockResolvedValue(undefined);
  const query = jest
    .spyOn(service, '$queryRaw')
    .mockResolvedValue([{ connection_test: 1 }]);
  const disconnect = jest
    .spyOn(service, '$disconnect')
    .mockResolvedValue(undefined);
  return { service, connect, query, disconnect };
}
describe('database client lifecycle', () => {
  it('checks connectivity after connecting and disconnects cleanly', async () => {
    const { service, connect, query, disconnect } = setup();
    await service.onModuleInit();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
    await service.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
  it('refuses startup without DATABASE_URL and makes no connection attempt', async () => {
    const { service, connect } = setup('');
    await expect(service.onModuleInit()).rejects.toThrow(
      'DATABASE_URL is not defined',
    );
    expect(connect).not.toHaveBeenCalled();
  });
  it('does not report startup success after a failed database probe', async () => {
    const { service, query } = setup();
    const error = new Error('database probe failed');
    query.mockRejectedValue(error);
    await expect(service.onModuleInit()).rejects.toBe(error);
  });
});
