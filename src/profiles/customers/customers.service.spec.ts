import { NotFoundException } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { staffActor } from '../../test/staff-actor';

function setup() {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    customerProfile: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 12, businessId: 3, addresses: [], notes: [] }),
    },
  };
  return {
    prisma,
    service: new CustomersService(prisma as any, {} as any, {} as any),
  };
}
describe('customer details ownership', () => {
  it('loads an undeleted customer in the authenticated business', async () => {
    const { service, prisma } = setup();
    await expect(service.findOne(12, 3, staffActor)).resolves.toMatchObject({
      id: 12,
      businessId: 3,
    });
    expect(prisma.customerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 12, businessId: 3, isDeleted: false },
      }),
    );
  });
  it('returns not-found if a stale or mismatched lookup returns another company', async () => {
    const { service, prisma } = setup();
    prisma.customerProfile.findFirst.mockResolvedValue({
      id: 12,
      businessId: 20,
      addresses: [],
      notes: [],
    });
    await expect(service.findOne(12, 3, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('rejects another company scope before reading customer data', async () => {
    const { service, prisma } = setup();
    await expect(service.findOne(12, 20, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.customerProfile.findFirst).not.toHaveBeenCalled();
  });
});
