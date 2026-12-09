import { FileInterceptor } from '@nestjs/platform-express';
import {
  UserAvatarService,
  MAX_AVATAR_BYTES,
  AvatarUpload,
} from './user-avatar.service';
import { UpdateUserDetailsDto } from './dtos/update-user-details.dto';
import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { SetUserBlockedDto } from './dtos/set-user-blocked.dto';
import { UserType } from '@prisma/client';
import { UserDto } from './dtos/user.dto';
import { UsersService } from './users.service';
import { Pagination } from 'src/dtos/pagination.dto';
import { UpdateUserDto } from './dtos/update-user.dto';
import {
  CurrentUser,
  UserRequestType,
} from './decorators/current-user.decorator';
import { SupabaseAuthGuard } from 'src/guards/supabase-auth.guard';
import { Permissions } from 'src/decorators/permissions.decorator';
import { Permission, getAllowedAppsForUser } from 'src/permissions/permissions';
import { UpdateUserRoleDto } from './dtos/update-user-role.dto';
import { ApproveStaffDto } from './dtos/register-staff.dto';
import { resolveBusinessScope } from 'src/common/business-scope';

@ApiTags('User')
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly avatars: UserAvatarService,
  ) {}

  @Post('me/avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1, fields: 0 },
    }),
  )
  async uploadMyAvatar(
    @CurrentUser() actor: UserRequestType,
    @UploadedFile() file: AvatarUpload,
  ) {
    return {
      ...(await this.avatars.upload(actor, file)),
      allowedApps: getAllowedAppsForUser(actor),
    };
  }
  @Delete('me/avatar')
  async removeMyAvatar(@CurrentUser() actor: UserRequestType) {
    return {
      ...(await this.avatars.remove(actor)),
      allowedApps: getAllowedAppsForUser(actor),
    };
  }
  @Patch('me')
  async updateMyProfile(
    @Body() body: Record<string, unknown>,
    @CurrentUser() currentUser: UserRequestType,
  ) {
    const user = await this.usersService.updateSelf(currentUser, body);
    return { ...user, allowedApps: getAllowedAppsForUser(currentUser) };
  }

  @Get()
  @Permissions(Permission.USER_READ)
  async getAllUsers(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @CurrentUser() currentUser: UserRequestType,
    @Query('businessId') businessId?: string,
    @Query('search') search?: string,
    @Query('type') type?: string,
    @Query('isBlocked') isBlocked?: string,
    @Query('linkableCustomer') linkableCustomer?: string,
  ): Promise<Pagination<UserDto>> {
    if (page < 1) throw new BadRequestException('Invalid page');
    if (
      type !== undefined &&
      !Object.values(UserType).includes(type as UserType)
    )
      throw new BadRequestException('Invalid user type');
    if (isBlocked !== undefined && !['true', 'false'].includes(isBlocked))
      throw new BadRequestException('Invalid blocked status');
    if (linkableCustomer !== undefined && linkableCustomer !== 'true')
      throw new BadRequestException('Invalid account filter');
    if (linkableCustomer && !currentUser.isAdmin && !currentUser.isSuperAdmin)
      throw new ForbiddenException('Admin access required');
    const users = await this.usersService.findAll({
      page,
      currentUser: {
        ...currentUser,
        businessId: resolveBusinessScope(currentUser, businessId),
      },
      search,
      linkableCustomer: linkableCustomer === 'true',
      type: type as UserType | undefined,
      isBlocked: isBlocked === undefined ? undefined : isBlocked === 'true',
    });

    return users;
  }

  @Patch(':id/block')
  @Permissions(Permission.USER_BLOCK)
  setBlocked(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SetUserBlockedDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    return this.usersService.setBlocked(
      id,
      body.isBlocked,
      actor,
      resolveBusinessScope(actor, businessId),
    );
  }

  @Get('pending-staff')
  @Permissions(Permission.USER_APPROVE)
  pendingStaff(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('search') search: string,
    @CurrentUser() actor: UserRequestType,
    @Query('type') type?: string,
    @Query('businessId') businessId?: string,
    @Query('isBlocked') isBlocked?: string,
  ) {
    if (isBlocked !== undefined && !['true', 'false'].includes(isBlocked))
      throw new BadRequestException('Invalid blocked status');
    if (
      type !== undefined &&
      !['driver', 'courier', 'manager', 'customer'].includes(type)
    )
      throw new BadRequestException('Invalid carrier type');
    return this.usersService.pendingStaff(
      Math.max(1, page),
      search,
      { ...actor, businessId: resolveBusinessScope(actor, businessId) },
      type as 'driver' | 'courier' | 'manager' | 'customer' | undefined,
      isBlocked === undefined ? undefined : isBlocked === 'true',
    );
  }

  @Post(':id/approve-staff')
  @Permissions(Permission.USER_APPROVE)
  approveStaff(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ApproveStaffDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    if (resolveBusinessScope(actor, businessId) !== actor.businessId)
      throw new ForbiddenException('Manage staff in your own business');
    return this.usersService.approveStaff(
      id,
      body.type,
      actor,
      body.customerProfileId,
    );
  }

  @Get('/:id')
  @Permissions(Permission.USER_READ)
  findUser(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') businessId?: string,
  ): Promise<UserDto> {
    return this.usersService.findOne(
      id,
      { phoneNumber: true, driverProfile: true, courierProfile: true },
      { ...actor, businessId: resolveBusinessScope(actor, businessId) },
    );
  }

  @Patch(':id/details')
  @Permissions(Permission.USER_DETAILS_UPDATE)
  updateDetails(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUserDetailsDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    return this.usersService.updateDetails(
      id,
      body,
      actor,
      resolveBusinessScope(actor, businessId),
    );
  }

  @Put('/:id')
  @UseGuards(SupabaseAuthGuard)
  async updateOwnUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUserDto,
    @CurrentUser() currentUser: UserRequestType,
  ): Promise<UserDto> {
    // Check if user is updating their own profile or is an admin
    if (
      currentUser.id !== id &&
      !currentUser.isAdmin &&
      !currentUser.isSuperAdmin
    ) {
      throw new ForbiddenException('You can only update your own profile');
    }

    return this.usersService.update(id, body, currentUser);
  }

  @Patch('/:id/role')
  @Permissions(Permission.USER_ROLE_UPDATE)
  updateUserRole(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUserRoleDto,
    @CurrentUser() currentUser: UserRequestType,
    @Query('businessId') businessId?: string,
  ): Promise<UserDto> {
    if (
      resolveBusinessScope(currentUser, businessId) !== currentUser.businessId
    )
      throw new ForbiddenException('Manage staff in your own business');
    return this.usersService.updateRole(id, body.type, currentUser);
  }

  @Delete('/:id')
  @Permissions(Permission.USER_DELETE)
  removeUser(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() actor: UserRequestType,
  ): Promise<void> {
    return this.usersService.remove(id, actor);
  }
}
