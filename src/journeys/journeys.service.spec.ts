import { NotFoundException } from '@nestjs/common';
import { JourneysService } from './journeys.service';
import { staffActor } from '../test/staff-actor';

function setup() {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    journey: {
      findUnique: jest.fn().mockResolvedValue({
        id: 12,
        businessId: 3,
        journeyNotes: [{ content: 'Latest note' }],
      }),
    },
  };
  return {
    prisma,
    service: new JourneysService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ),
  };
}
describe('journey details access', () => {
  it('returns an own-business journey with its latest note', async () => {
    const { service } = setup();
    await expect(service.findOneForUser(12, staffActor)).resolves.toMatchObject(
      { id: 12, businessId: 3, notes: 'Latest note' },
    );
  });
  it('does not return another company journey when its ID is known', async () => {
    const { service, prisma } = setup();
    prisma.journey.findUnique.mockResolvedValue({
      id: 12,
      businessId: 20,
      journeyNotes: [],
    });
    await expect(service.findOneForUser(12, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('does not query journey details for an inactive company', async () => {
    const { service, prisma } = setup();
    prisma.business.findUnique.mockResolvedValue({ id: 3, isActive: false });
    await expect(service.findOneForUser(12, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.journey.findUnique).not.toHaveBeenCalled();
  });
});
