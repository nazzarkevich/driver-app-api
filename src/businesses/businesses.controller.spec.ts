import { BusinessesController } from './businesses.controller';
import { staffActor } from '../test/staff-actor';

describe('business controller isolation', () => {
  it('uses the authenticated business for the current-company endpoint', async () => {
    const getCurrentBusiness = jest.fn().mockResolvedValue({ id: 3 });
    const controller = new BusinessesController({ getCurrentBusiness } as any);
    await expect(controller.getCurrentBusiness(staffActor)).resolves.toEqual({
      id: 3,
    });
    expect(getCurrentBusiness).toHaveBeenCalledWith(3);
  });
  it('rejects another company before reading or updating it, including for ordinary admins', async () => {
    const service = { findOne: jest.fn(), update: jest.fn() };
    const controller = new BusinessesController(service as any);
    const admin = { ...staffActor, isAdmin: true };
    await expect(controller.findBusiness(admin, 20)).rejects.toThrow(
      'Access denied',
    );
    expect(() => controller.updateBusiness(admin, 20, {})).toThrow(
      'Access denied',
    );
    expect(service.findOne).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });
  it('allows an explicitly selected business for a superadmin', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 20 });
    const controller = new BusinessesController({ findOne } as any);
    await expect(
      controller.findBusiness({ ...staffActor, isSuperAdmin: true }, 20),
    ).resolves.toEqual({ id: 20 });
    expect(findOne).toHaveBeenCalledWith(20);
  });
});
