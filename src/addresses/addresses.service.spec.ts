import { NotFoundException } from '@nestjs/common';
import { AddressesService } from './addresses.service';

const input = {
  profileId: 12,
  countryIsoCode: 'GB',
  line1: '10 High Street',
  city: 'London',
  postcode: 'SW1A 1AA',
};
function setup() {
  const tx = {
    customerProfile: { findFirst: jest.fn().mockResolvedValue({ id: 12 }) },
    address: {
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    country: { findUnique: jest.fn().mockResolvedValue({ id: 1 }) },
    $transaction: jest.fn(async (callback) => callback(tx)),
  };
  return { service: new AddressesService(prisma as any), prisma, tx };
}
describe('address creation ownership and defaults', () => {
  it('makes the first saved address primary in the customer company', async () => {
    const { service, tx } = setup();
    await service.createAddress(input, 3);
    expect(tx.customerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 12, businessId: 3, isDeleted: false },
      }),
    );
    expect(tx.address.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        profileId: 12,
        businessId: 3,
        isPrimary: true,
        street: '10 High Street',
        countryId: 1,
      }),
    });
  });
  it('does not create an address for another company customer', async () => {
    const { service, tx } = setup();
    tx.customerProfile.findFirst.mockResolvedValue(null);
    await expect(service.createAddress(input, 3)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.address.create).not.toHaveBeenCalled();
    expect(tx.address.updateMany).not.toHaveBeenCalled();
  });
  it('preserves the existing default when an additional address is optional', async () => {
    const { service, tx } = setup();
    tx.address.count.mockResolvedValue(1);
    await service.createAddress(input, 3);
    expect(tx.address.updateMany).not.toHaveBeenCalled();
    expect(tx.address.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isPrimary: false }),
    });
  });
});
