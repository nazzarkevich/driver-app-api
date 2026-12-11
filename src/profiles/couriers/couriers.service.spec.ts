import { NotFoundException } from '@nestjs/common';
import { UserType } from '@prisma/client';
import { CouriersService } from './couriers.service';

function setup() {
  const findFirst = jest.fn().mockResolvedValue({
    id: 12,
    userId: 7,
    user: { id: 7, firstName: 'Test' },
  });
  const service = new CouriersService(
    { courierProfile: { findFirst } } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { service, findFirst };
}
describe('couriers operational profile eligibility', () => {
  it('returns a profile only through the approved own-business account lookup', async () => {
    const { service, findFirst } = setup();
    await expect(service.findCourierProfile(12, 3)).resolves.toMatchObject({
      id: 12,
      userId: 7,
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 12,
          isDeleted: false,
          user: {
            businessId: 3,
            isDeleted: false,
            type: UserType.ParcelCourier,
            staffApprovalStatus: 'Approved',
          },
        },
      }),
    );
  });
  it('returns not-found for a deleted, pending or other-business profile', async () => {
    const { service, findFirst } = setup();
    findFirst.mockResolvedValue(null);
    await expect(service.findCourierProfile(12, 3)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
