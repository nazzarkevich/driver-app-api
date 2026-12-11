import { DriversController } from './drivers.controller';
import { staffActor } from '../../test/staff-actor';

describe('drivers profile business scope', () => {
  it('reads the profile only within the authenticated company', async () => {
    const lookup = jest.fn().mockResolvedValue({ id: 12 });
    const controller = new DriversController({ findOne: lookup } as any);
    await expect(controller.getDriverProfile(12, staffActor)).resolves.toEqual({
      id: 12,
    });
    expect(lookup).toHaveBeenCalledWith(12, 3);
  });
  it('rejects ordinary admin scope overrides before looking up the profile', async () => {
    const lookup = jest.fn();
    const controller = new DriversController({ findOne: lookup } as any);
    await expect(
      controller.getDriverProfile(12, { ...staffActor, isAdmin: true }, '20'),
    ).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
  it('permits an explicit superadmin company scope', async () => {
    const lookup = jest.fn().mockResolvedValue({ id: 12 });
    const controller = new DriversController({ findOne: lookup } as any);
    await controller.getDriverProfile(
      12,
      { ...staffActor, isSuperAdmin: true },
      '20',
    );
    expect(lookup).toHaveBeenCalledWith(12, 20);
  });
});
