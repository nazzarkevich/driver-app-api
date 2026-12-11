import { NotFoundException } from '@nestjs/common';
import { UserType } from '@prisma/client';
import { ParcelsService } from './parcels.service';
import { staffActor } from '../test/staff-actor';

function setup() {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    parcel: {
      findUnique: jest.fn().mockResolvedValue({
        id: 12,
        businessId: 20,
        senderId: 100,
        recipientId: 101,
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ customerProfileId: 102 }),
    },
  };
  return {
    prisma,
    service: new ParcelsService(prisma as any, {} as any, {} as any, {} as any),
  };
}
describe('parcel record access denial', () => {
  it('does not expose a parcel from another business to a manager', async () => {
    const { service } = setup();
    await expect(service.findOne(12, 3, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('rejects cross-business scope before loading parcel data', async () => {
    const { service, prisma } = setup();
    await expect(service.findOne(12, 20, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.parcel.findUnique).not.toHaveBeenCalled();
  });
  it('does not let a customer read an unrelated parcel in the same company', async () => {
    const { service, prisma } = setup();
    prisma.parcel.findUnique.mockResolvedValue({
      id: 12,
      businessId: 3,
      senderId: 100,
      recipientId: 101,
    });
    await expect(
      service.findOne(12, 3, { ...staffActor, type: UserType.Customer }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
