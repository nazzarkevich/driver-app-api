import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserType } from '@prisma/client';
import { UsersController } from './users.controller';
import { UserRequestType } from './decorators/current-user.decorator';
import { SetUserBlockedDto } from './dtos/set-user-blocked.dto';
import { validate } from 'class-validator';
import { PermissionsGuard } from '../guards/permissions.guard';
import { Reflector } from '@nestjs/core';
import { Permission } from '../permissions/permissions';
const actor = {
  id: 7,
  businessId: 3,
  isAdmin: true,
  isSuperAdmin: false,
  type: UserType.Member,
} as UserRequestType;
describe('UsersController registry', () => {
  const service = { findAll: jest.fn(), setBlocked: jest.fn() };
  const controller = new UsersController(service as any, {} as any);
  beforeEach(() => jest.clearAllMocks());
  it('preserves defaults and resolves superadmin scope for reads', async () => {
    await controller.getAllUsers(1, actor);
    expect(service.findAll).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, currentUser: actor }),
    );
    await controller.getAllUsers(
      2,
      { ...actor, isSuperAdmin: true },
      '4',
      'name',
      'Customer',
      'false',
    );
    expect(service.findAll).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currentUser: expect.objectContaining({ businessId: 4 }),
        search: 'name',
        type: 'Customer',
        isBlocked: false,
      }),
    );
  });
  it('rejects malformed filters and unauthorized business overrides', async () => {
    await expect(controller.getAllUsers(0, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      controller.getAllUsers(1, actor, undefined, undefined, 'bad'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.getAllUsers(1, actor, undefined, undefined, undefined, 'yes'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.getAllUsers(1, actor, '4')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(service.findAll).not.toHaveBeenCalled();
  });
  it('passes explicit block state with scoped business', () => {
    controller.setBlocked(
      21,
      { isBlocked: false },
      { ...actor, isSuperAdmin: true },
      '4',
    );
    expect(service.setBlocked).toHaveBeenCalledWith(
      21,
      false,
      expect.objectContaining({ id: 7, businessId: 3 }),
      4,
    );
  });
  it.each([undefined, null, 'true', 1])(
    'rejects invalid block body %s',
    async (value) => {
      const dto = Object.assign(new SetUserBlockedDto(), { isBlocked: value });
      expect((await validate(dto)).length).toBeGreaterThan(0);
    },
  );
  it('grants registry read and blocking to admins but not ordinary members', () => {
    const reflector = {
      getAllAndOverride: jest.fn((key) =>
        key === 'isPublic'
          ? false
          : [Permission.USER_READ, Permission.USER_BLOCK],
      ),
    };
    const guard = new PermissionsGuard(reflector as unknown as Reflector);
    const context = (account) =>
      ({
        getHandler: () => null,
        getClass: () => null,
        switchToHttp: () => ({ getRequest: () => ({ currentUser: account }) }),
      }) as any;
    expect(guard.canActivate(context(actor))).toBe(true);
    expect(guard.canActivate(context({ ...actor, isAdmin: false }))).toBe(
      false,
    );
  });
});
