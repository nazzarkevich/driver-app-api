import { CustomersController } from './customers.controller';
import { staffActor } from '../../test/staff-actor';

describe('customer detail business boundary', () => {
  it('forwards the authenticated actor and company to the detail read', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 12, businessId: 3 });
    const controller = new CustomersController({ findOne } as any);
    await expect(
      controller.findCustomer(staffActor, 12),
    ).resolves.toMatchObject({ id: 12 });
    expect(findOne).toHaveBeenCalledWith(12, 3, staffActor);
  });
  it('rejects company overrides by ordinary admins before reading customer data', async () => {
    const findOne = jest.fn();
    const controller = new CustomersController({ findOne } as any);
    await expect(
      controller.findCustomer({ ...staffActor, isAdmin: true }, 12, '20'),
    ).rejects.toThrow();
    expect(findOne).not.toHaveBeenCalled();
  });
  it('supports explicit superadmin scope without mutating the authenticated actor', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 12, businessId: 20 });
    const controller = new CustomersController({ findOne } as any);
    const actor = Object.freeze({ ...staffActor, isSuperAdmin: true });
    await controller.findCustomer(actor, 12, '20');
    expect(findOne).toHaveBeenCalledWith(12, 20, actor);
    expect(actor.businessId).toBe(3);
  });
});
