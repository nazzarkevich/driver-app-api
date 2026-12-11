import { AddressesController } from './addresses.controller';
import { staffActor } from '../test/staff-actor';

describe('address controller business scope', () => {
  it('loads only the authenticated company addresses', async () => {
    const findAll = jest.fn().mockResolvedValue([{ id: 12 }]);
    const controller = new AddressesController({ findAll } as any);
    await expect(controller.findAllAddresses(staffActor)).resolves.toEqual([
      { id: 12 },
    ]);
    expect(findAll).toHaveBeenCalledWith(3);
  });
  it('does not let a body business ID change the address creation scope', async () => {
    const createAddress = jest.fn().mockResolvedValue(undefined);
    const controller = new AddressesController({ createAddress } as any);
    const body = { profileId: 12, businessId: 20 } as any;
    await controller.createAddress(staffActor, body);
    expect(createAddress).toHaveBeenCalledWith(body, 3);
  });
});
