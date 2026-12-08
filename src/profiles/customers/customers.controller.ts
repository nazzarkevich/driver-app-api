import {
  PrepareCustomerAccountDto,
  LinkCustomerAccountDto,
} from './dtos/customer-account.dto';
import { customerBusinessScope } from './customer-business-scope';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseBoolPipe,
  DefaultValuePipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiQuery, ApiOperation, ApiBody } from '@nestjs/swagger';

import { CustomersService } from './customers.service';
import { CreateCustomerProfileDto } from './dtos/create-customer-profile.dto';
import { UpdateCustomerProfileDto } from './dtos/update-customer-profile.dto';
import { CustomerProfileDto } from './dtos/customer-profile.dto';
import { CreateCustomerNoteDto } from './dtos/create-customer-note.dto';
import { GrantAccessDto } from './dtos/grant-access.dto';
import {
  CurrentUser,
  UserRequestType,
} from 'src/users/decorators/current-user.decorator';
import { Pagination } from 'src/dtos/pagination.dto';
import { AddAddressDto } from 'src/addresses/dtos/add-address.dto';
import { UpdateAddressDto } from 'src/addresses/dtos/update-address.dto';
import { Permissions } from 'src/decorators/permissions.decorator';
import { Permission } from 'src/permissions/permissions';
import {
  ArchiveCustomerNovaPostAddressDto,
  CreateCustomerNovaPostAddressDto,
  ReplaceCustomerNovaPostAddressDto,
  UpdateCustomerNovaPostAddressDto,
} from './dtos/customer-nova-post-address.dto';

@ApiTags('Customer Profile')
@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post()
  @Permissions(Permission.CUSTOMER_CREATE)
  @ApiOperation({ summary: 'Create a new customer profile' })
  @ApiBody({
    type: CreateCustomerProfileDto,
    examples: {
      'uk-customer': {
        summary: 'UK Customer',
        value: {
          firstName: 'John',
          lastName: 'Doe',
          gender: 'Male',
          phoneNumber: {
            number: '07950999888',
            countryCode: '+44',
          },
          note: 'Regular customer',
          address: {
            street: '123 High Street',
            city: 'London',
            region: 'Greater London',
            countryIsoCode: 'GB',
            postcode: 'SW1A 1AA',
            flat: '4B',
          },
        },
      },
    },
  })
  async createProfile(
    @CurrentUser() currentUser: UserRequestType,
    @Body() body: CreateCustomerProfileDto,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.createProfile(
      body,
      customerBusinessScope(currentUser, businessId),
      currentUser.id,
    );
  }

  @Get('notification-consent-notice')
  @Permissions(Permission.CUSTOMER_CREATE)
  consentNotice(
    @CurrentUser() user: UserRequestType,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.notificationConsentNotice(
      customerBusinessScope(user, businessId),
    );
  }

  @Get(':id/notification-consent')
  @Permissions(Permission.CUSTOMER_READ)
  consent(
    @CurrentUser() user: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.notificationConsent(
      id,
      customerBusinessScope(user, businessId),
    );
  }

  @Post(':id/notification-consent/withdraw')
  @Permissions(Permission.CUSTOMER_UPDATE)
  withdrawConsent(
    @CurrentUser() user: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.withdrawNotificationConsent(
      id,
      customerBusinessScope(user, businessId),
      user.id,
    );
  }

  @Get()
  @Permissions(Permission.CUSTOMER_READ)
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({
    name: 'businessId',
    required: false,
    type: Number,
    description: 'Business scope override for superadmins',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search by first name, last name, or phone number',
  })
  @ApiQuery({
    name: 'isBlocked',
    required: false,
    type: Boolean,
    description: 'Filter by blocked status',
  })
  @ApiQuery({
    name: 'originCountryId',
    required: false,
    type: Number,
    description:
      'Match active saved addresses by country ID, including Nova Post branches for Ukraine',
  })
  @ApiQuery({
    name: 'isActive',
    required: false,
    type: Boolean,
    description: 'Filter by active status',
  })
  async findAllCustomers(
    @CurrentUser() currentUser: UserRequestType,
    @Query('page') page?: string,
    @Query('search') search?: string,
    @Query('isBlocked') isBlocked?: string,
    @Query('originCountryId') originCountryId?: string,
    @Query('isActive') isActive?: string,
    @Query('businessId') businessId?: string,
  ): Promise<Pagination<CustomerProfileDto> | CustomerProfileDto[]> {
    const scopedBusinessId = customerBusinessScope(currentUser, businessId);
    const pageNumber = page ? parseInt(page, 10) : undefined;
    const isBlockedBoolean =
      isBlocked !== undefined ? isBlocked === 'true' : undefined;
    const originCountryIdNumber = originCountryId
      ? parseInt(originCountryId, 10)
      : undefined;
    const isActiveBoolean =
      isActive !== undefined ? isActive === 'true' : undefined;

    return this.customersService.findAll(
      scopedBusinessId,
      pageNumber,
      search,
      isBlockedBoolean,
      originCountryIdNumber,
      isActiveBoolean,
      currentUser,
    );
  }

  @Get('/:id/recipient-suggestions')
  @Permissions(Permission.CUSTOMER_READ)
  @ApiOperation({
    summary: 'Get frequent recipient suggestions for a customer',
  })
  getRecipientSuggestions(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.customersService.getRecipientSuggestions(
      id,
      currentUser.businessId,
    );
  }

  @Get('/:id')
  @Permissions(Permission.CUSTOMER_READ)
  async findCustomer(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ) {
    const profiles = await this.customersService.findOne(
      id,
      customerBusinessScope(currentUser, businessId),
      currentUser,
    );

    return profiles;
  }

  @Put('/:id')
  @Permissions(Permission.CUSTOMER_UPDATE)
  updateCustomer(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateCustomerProfileDto,
  ) {
    return this.customersService.update(id, body, currentUser.businessId);
  }

  @Patch('/:id/block')
  @Permissions(Permission.CUSTOMER_BLOCK)
  async toggleBlockCustomer(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() currentUser: UserRequestType,
  ): Promise<CustomerProfileDto> {
    return this.customersService.toggleBlock(id, currentUser);
  }

  @Delete('/:id')
  @Permissions(Permission.CUSTOMER_DELETE)
  removeCustomer(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.customersService.remove(id, currentUser.businessId);
  }

  @Post(':id/account')
  @Permissions(Permission.CUSTOMER_GRANT_ACCESS)
  prepareAccount(
    @CurrentUser() actor: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PrepareCustomerAccountDto,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.prepareAccount(
      id,
      body.email,
      actor,
      customerBusinessScope(actor, businessId),
    );
  }
  @Put(':id/account')
  @Permissions(Permission.CUSTOMER_GRANT_ACCESS)
  linkAccount(
    @CurrentUser() actor: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: LinkCustomerAccountDto,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.linkAccount(
      id,
      body.userId,
      actor,
      customerBusinessScope(actor, businessId),
    );
  }

  @Post('/:id/grant-access')
  @Permissions(Permission.CUSTOMER_GRANT_ACCESS)
  @ApiOperation({
    summary:
      'Grant account access to a customer (admin creates User + AuthProfile with temporary password)',
  })
  @ApiBody({ type: GrantAccessDto })
  async grantAccess(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: GrantAccessDto,
  ): Promise<CustomerProfileDto> {
    return this.customersService.grantAccess(id, body, currentUser);
  }

  @Post('/:id/notes')
  @Permissions(Permission.CUSTOMER_NOTE_CREATE)
  @ApiOperation({ summary: 'Add a note to customer profile' })
  @ApiBody({ type: CreateCustomerNoteDto })
  addNote(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerProfileId: number,
    @Body() body: CreateCustomerNoteDto,
  ) {
    return this.customersService.addNote(
      customerProfileId,
      body.content,
      currentUser.id,
      currentUser.businessId,
    );
  }

  @Get('/:id/notes')
  @Permissions(Permission.CUSTOMER_NOTE_READ)
  @ApiOperation({ summary: 'Get all notes for a customer profile' })
  getNotes(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerProfileId: number,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.getNotes(
      customerProfileId,
      customerBusinessScope(currentUser, businessId),
      currentUser,
    );
  }

  @Delete('/:id/notes/:noteId')
  @Permissions(Permission.CUSTOMER_NOTE_DELETE)
  @ApiOperation({ summary: 'Delete a note from customer profile' })
  deleteNote(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerProfileId: number,
    @Param('noteId', ParseIntPipe) noteId: number,
  ) {
    return this.customersService.deleteNote(
      noteId,
      currentUser.id,
      currentUser.businessId,
    );
  }

  @Post('/:id/addresses')
  @Permissions(Permission.CUSTOMER_ADDRESS_CREATE)
  @ApiOperation({ summary: 'Add an address to a customer profile' })
  @ApiBody({ type: AddAddressDto })
  addAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Body() body: AddAddressDto,
  ): Promise<CustomerProfileDto> {
    return this.customersService.addAddress(
      customerId,
      body,
      currentUser.businessId,
    );
  }

  @Get('/:id/destinations')
  @Permissions(Permission.CUSTOMER_READ)
  @ApiOperation({
    summary: 'Get selectable parcel destinations for a customer',
  })
  getDestinations(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
  ) {
    return this.customersService.getDestinations(
      customerId,
      currentUser.businessId,
    );
  }

  @Get('/:id/nova-post-addresses')
  @Permissions(Permission.CUSTOMER_READ)
  @ApiOperation({
    summary: 'List active or archived saved Nova Post addresses',
  })
  getNovaPostAddresses(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Query('isArchived', new DefaultValuePipe(false), ParseBoolPipe)
    isArchived: boolean,
    @Query('businessId') businessId?: string,
  ) {
    return this.customersService.getNovaPostAddresses(
      customerId,
      customerBusinessScope(currentUser, businessId),
      isArchived,
      currentUser,
    );
  }

  @Patch('/:id/nova-post-addresses/:addressId/archive')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({
    summary: 'Archive a saved Nova Post address without changing parcels',
  })
  archiveNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() body: ArchiveCustomerNovaPostAddressDto,
  ) {
    return this.customersService.archiveNovaPostAddress(
      customerId,
      addressId,
      currentUser.businessId,
      body.replacementDefaultAddressId,
    );
  }

  @Patch('/:id/nova-post-addresses/:addressId/restore')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({ summary: 'Restore an archived saved Nova Post address' })
  restoreNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ) {
    return this.customersService.restoreNovaPostAddress(
      customerId,
      addressId,
      currentUser.businessId,
    );
  }

  @Post('/:id/nova-post-addresses')
  @Permissions(Permission.CUSTOMER_ADDRESS_CREATE)
  @ApiOperation({ summary: 'Save a Nova Post warehouse for a customer' })
  addNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Body() body: CreateCustomerNovaPostAddressDto,
  ): Promise<CustomerProfileDto> {
    return this.customersService.addNovaPostAddress(
      customerId,
      body,
      currentUser.businessId,
    );
  }

  @Post('/:id/nova-post-addresses/:addressId/replace')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({
    summary:
      'Replace a saved Nova Post branch atomically while preserving parcel history',
  })
  replaceNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() body: ReplaceCustomerNovaPostAddressDto,
  ) {
    return this.customersService.replaceNovaPostAddress(
      customerId,
      addressId,
      body,
      currentUser.businessId,
    );
  }

  @Patch('/:id/nova-post-addresses/:addressId')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({ summary: 'Update a saved Nova Post address' })
  updateNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() body: UpdateCustomerNovaPostAddressDto,
  ): Promise<CustomerProfileDto> {
    return this.customersService.updateNovaPostAddress(
      customerId,
      addressId,
      body,
      currentUser.businessId,
    );
  }

  @Patch('/:id/nova-post-addresses/:addressId/default')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({ summary: 'Set the default Nova Post address' })
  setDefaultNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ): Promise<CustomerProfileDto> {
    return this.customersService.setDefaultNovaPostAddress(
      customerId,
      addressId,
      currentUser.businessId,
    );
  }

  @Delete('/:id/nova-post-addresses/:addressId')
  @Permissions(Permission.CUSTOMER_ADDRESS_DELETE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a saved Nova Post address' })
  removeNovaPostAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ): Promise<void> {
    return this.customersService.removeNovaPostAddress(
      customerId,
      addressId,
      currentUser.businessId,
    );
  }

  @Patch('/:id/addresses/:addressId')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({ summary: 'Update an address of a customer profile' })
  updateAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() body: UpdateAddressDto,
  ): Promise<CustomerProfileDto> {
    return this.customersService.updateAddress(
      customerId,
      addressId,
      body,
      currentUser.businessId,
    );
  }

  @Patch('/:id/addresses/:addressId/primary')
  @Permissions(Permission.CUSTOMER_ADDRESS_UPDATE)
  @ApiOperation({ summary: 'Set an address as primary for a customer profile' })
  setPrimaryAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ): Promise<CustomerProfileDto> {
    return this.customersService.setPrimaryAddress(
      customerId,
      addressId,
      currentUser.businessId,
    );
  }

  @Delete('/:id/addresses/:addressId')
  @Permissions(Permission.CUSTOMER_ADDRESS_DELETE)
  @ApiOperation({ summary: 'Remove an address from a customer profile' })
  @HttpCode(HttpStatus.NO_CONTENT)
  removeAddress(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) customerId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ): Promise<void> {
    return this.customersService.removeAddress(
      customerId,
      addressId,
      currentUser.businessId,
    );
  }
}
