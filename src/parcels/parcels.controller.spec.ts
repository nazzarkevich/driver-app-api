import { NotFoundException } from '@nestjs/common';
import { ParcelsController } from './parcels.controller';
import { staffActor } from '../test/staff-actor';

describe('parcel detail scope', () => {
  const controller = (findOne: jest.Mock) =>
    new ParcelsController({ findOne } as any, {} as any, {} as any, {} as any);
  it('reads in the active business and returns the matching parcel', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 12, businessId: 3 });
    await expect(
      controller(findOne).findParcel(staffActor, 12),
    ).resolves.toEqual({ id: 12, businessId: 3 });
    expect(findOne).toHaveBeenCalledWith(12, 3, staffActor);
  });
  it('rejects an ordinary admin business override before querying parcels', async () => {
    const findOne = jest.fn();
    await expect(
      controller(findOne).findParcel(
        { ...staffActor, isAdmin: true },
        12,
        '20',
      ),
    ).rejects.toThrow();
    expect(findOne).not.toHaveBeenCalled();
  });
  it('does not disclose a mismatched result even to a superadmin scoped to one company', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 12, businessId: 30 });
    await expect(
      controller(findOne).findParcel(
        { ...staffActor, isSuperAdmin: true },
        12,
        '20',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
