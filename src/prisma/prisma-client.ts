import { PrismaClient } from '@prisma/client';
import { pagination } from 'prisma-extension-pagination';

export function createPaginatedClient(client: PrismaClient) {
  return client.$extends(
    pagination({ pages: { includePageCount: true, limit: 15 } }),
  );
}
