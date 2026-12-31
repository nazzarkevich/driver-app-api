import { resolveBusinessScope } from 'src/common/business-scope';
import { JourneyListItemDto } from './dtos/journey-list-item.dto';
import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiQuery, ApiOperation, ApiBody } from '@nestjs/swagger';

import { Permissions } from 'src/decorators/permissions.decorator';
import { Permission } from 'src/permissions/permissions';

import { JourneyDto } from './dtos/journey.dto';
import { Pagination } from 'src/dtos/pagination.dto';
import { JourneysService } from './journeys.service';
import { JourneySummaryService } from './services/journey-summary.service';
import { JourneySummaryDto } from './dtos/journey-summary.dto';
import { ParcelDto } from 'src/parcels/dtos/parcel.dto';
import { CreateJourneyDto } from './dtos/create-journey.dto';
import { CreateJourneyNoteDto } from './dtos/create-journey-note.dto';
import { UpdateJourneyDto } from './dtos/update-journey.dto';
import {
  CancelJourneyDto,
  ReverseJourneyStatusDto,
  TransitionJourneyDto,
} from './dtos/transition-journey.dto';
import { JourneyParcelMetricsDto } from './dtos/journey-parcel-metrics.dto';
import { VehicleDto } from 'src/vehicles/dtos/vehicle.dto';
import {
  CurrentUser,
  UserRequestType,
} from 'src/users/decorators/current-user.decorator';

@ApiTags('Journey')
@Controller('journeys')
export class JourneysController {
  constructor(
    private readonly journeysService: JourneysService,
    private readonly journeySummaryService: JourneySummaryService,
  ) {}

  @Get('/:id/summary')
  @Permissions(Permission.JOURNEY_READ)
  getSummary(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ): Promise<JourneySummaryDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeySummaryService.summary(id, currentUser);
  }

  @Post('/:id/close')
  @Permissions(Permission.JOURNEY_COMPLETE)
  async closeJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TransitionJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    await this.journeySummaryService.close(id, body, currentUser);
    return this.journeysService.findOneForUser(id, currentUser);
  }

  @Post()
  @Permissions(Permission.JOURNEY_CREATE)
  async createJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Body() body: CreateJourneyDto,
  ): Promise<JourneyDto> {
    return this.journeysService.createJourney(body, currentUser);
  }

  @Post('/:id/complete')
  @Permissions(Permission.JOURNEY_COMPLETE)
  async completeJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TransitionJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.completeJourney(id, body, currentUser);
  }

  @Post('/:id/parcels/out-for-delivery')
  @Permissions(Permission.JOURNEY_COMPLETE, Permission.PARCEL_STATUS_UPDATE)
  dispatchParcels(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TransitionJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<{ updatedCount: number }> {
    return this.journeysService.dispatchParcels(id, body, {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    });
  }

  @Post('/:id/parcels/deliver')
  @Permissions(Permission.JOURNEY_COMPLETE)
  deliverEligibleParcels(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TransitionJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<{ updatedCount: number }> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.deliverEligibleParcels(id, body, currentUser);
  }

  @Post('/:id/start')
  @Permissions(Permission.JOURNEY_START)
  startJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TransitionJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.startJourney(id, body, currentUser);
  }

  @Post('/:id/cancel')
  @Permissions(Permission.JOURNEY_COMPLETE)
  cancelJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CancelJourneyDto,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.cancelJourney(id, body, currentUser);
  }

  @Post('/:id/status/reverse')
  @Permissions(Permission.JOURNEY_UPDATE)
  reverseJourneyStatus(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReverseJourneyStatusDto,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.reverseStatus(id, body, currentUser);
  }

  @Get('/available-vehicles')
  @Permissions(Permission.JOURNEY_CREATE)
  @ApiQuery({
    name: 'date',
    required: true,
    type: String,
    description: 'Date in ISO format (YYYY-MM-DD)',
  })
  @ApiQuery({ name: 'excludeJourneyId', required: false, type: Number })
  async getAvailableVehicles(
    @CurrentUser() currentUser: UserRequestType,
    @Query('date') date: string,
    @Query('excludeJourneyId') excludeJourneyId?: string,
  ): Promise<VehicleDto[]> {
    const departureDate = new Date(date);
    if (Number.isNaN(departureDate.getTime())) {
      throw new BadRequestException('Invalid departure date');
    }
    const excludedId =
      excludeJourneyId === undefined ? undefined : Number(excludeJourneyId);
    if (
      excludeJourneyId !== undefined &&
      (!/^[1-9]\d*$/.test(excludeJourneyId) ||
        !Number.isSafeInteger(excludedId))
    ) {
      throw new BadRequestException('Invalid excluded journey ID');
    }
    return this.journeysService.getAvailableVehicles(
      departureDate,
      currentUser.businessId,
      excludedId,
    );
  }

  @Get('/:id')
  @Permissions(Permission.JOURNEY_READ)
  async findJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.findOneForUser(id, currentUser);
  }

  @Get('/:id/parcel-metrics')
  @Permissions(Permission.JOURNEY_READ)
  async getParcelMetrics(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Query('businessId') businessId?: string,
  ): Promise<JourneyParcelMetricsDto> {
    currentUser = {
      ...currentUser,
      businessId: resolveBusinessScope(currentUser, businessId),
    };
    return this.journeysService.getParcelMetrics(id, currentUser);
  }

  @Get()
  @Permissions(Permission.JOURNEY_READ)
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search by journey number, driver name or vehicle',
  })
  @ApiQuery({ name: 'isCompleted', required: false, type: Boolean })
  @ApiQuery({ name: 'hasTrailer', required: false, type: Boolean })
  @ApiQuery({ name: 'driverProfileId', required: false, type: Number })
  @ApiQuery({
    name: 'startDate',
    required: false,
    type: String,
    description: 'Filter journeys from this date (ISO format: YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'endDate',
    required: false,
    type: String,
    description: 'Filter journeys until this date (ISO format: YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'startCountryId',
    required: false,
    type: Number,
    description:
      'Filter journeys by origin country ID (1: Ukraine, 2: United Kingdom)',
  })
  @ApiQuery({
    name: 'endCountryId',
    required: false,
    type: Number,
    description:
      'Filter journeys by destination country ID (1: Ukraine, 2: United Kingdom)',
  })
  async findAllJourneys(
    @CurrentUser() currentUser: UserRequestType,
    @Query('page') page?: string,
    @Query('isCompleted') isCompleted?: string,
    @Query('driverProfileId') driverProfileId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('startCountryId') startCountryId?: string,
    @Query('endCountryId') endCountryId?: string,
    @Query('search') search?: string,
    @Query('summaryOnly') summaryOnly?: string,
    @Query('hasTrailer') hasTrailer?: string,
  ): Promise<Pagination<JourneyDto | JourneyListItemDto> | JourneyDto[]> {
    if (
      hasTrailer !== undefined &&
      hasTrailer !== 'true' &&
      hasTrailer !== 'false'
    ) {
      throw new BadRequestException('Invalid trailer filter');
    }
    const trailerStatus =
      hasTrailer === undefined ? undefined : hasTrailer === 'true';
    const pageNumber = page ? parseInt(page, 10) : undefined;
    const completedStatus =
      isCompleted !== undefined ? isCompleted === 'true' : undefined;
    const driverProfileIdNumber = driverProfileId
      ? parseInt(driverProfileId, 10)
      : undefined;

    const startDateParsed = startDate ? new Date(startDate) : undefined;
    const endDateParsed = endDate ? new Date(endDate) : undefined;
    const startCountryIdNumber = startCountryId
      ? parseInt(startCountryId, 10)
      : undefined;
    const endCountryIdNumber = endCountryId
      ? parseInt(endCountryId, 10)
      : undefined;

    return this.journeysService.findAll(
      currentUser.businessId,
      pageNumber,
      completedStatus,
      driverProfileIdNumber,
      startDateParsed,
      endDateParsed,
      startCountryIdNumber,
      endCountryIdNumber,
      currentUser,
      search,
      summaryOnly === 'true',
      trailerStatus,
    );
  }

  @Put('/:id')
  @Permissions(Permission.JOURNEY_UPDATE)
  updateJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateJourneyDto,
  ): Promise<JourneyDto> {
    return this.journeysService.update(id, body, currentUser);
  }

  @Delete('/:id')
  @Permissions(Permission.JOURNEY_DELETE)
  async removeJourney(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.journeysService.remove(id, currentUser.businessId);
  }

  @Get('/:journeyId/parcels')
  @Permissions(Permission.JOURNEY_READ)
  async findJourneyParcels(
    @CurrentUser() currentUser: UserRequestType,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Param('journeyId', ParseIntPipe) journeyId: number,
  ): Promise<Pagination<ParcelDto>> {
    return this.journeysService.findParcelsByJourneyId(
      page,
      journeyId,
      currentUser.businessId,
    );
  }

  @Post('/:id/notes')
  @Permissions(Permission.JOURNEY_NOTE_CREATE)
  @ApiOperation({ summary: 'Add a note to journey' })
  @ApiBody({ type: CreateJourneyNoteDto })
  addNote(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) journeyId: number,
    @Body() body: CreateJourneyNoteDto,
  ) {
    return this.journeysService.addNote(
      journeyId,
      body.content,
      currentUser.id,
      currentUser.businessId,
    );
  }

  @Get('/:id/notes')
  @Permissions(Permission.JOURNEY_NOTE_READ)
  @ApiOperation({ summary: 'Get all notes for a journey' })
  getNotes(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) journeyId: number,
  ) {
    return this.journeysService.getNotes(journeyId, currentUser.businessId);
  }

  @Delete('/:id/notes/:noteId')
  @Permissions(Permission.JOURNEY_NOTE_DELETE)
  @ApiOperation({ summary: 'Delete a note from journey' })
  deleteNote(
    @CurrentUser() currentUser: UserRequestType,
    @Param('id', ParseIntPipe) journeyId: number,
    @Param('noteId', ParseIntPipe) noteId: number,
  ) {
    return this.journeysService.deleteNote(
      noteId,
      currentUser.id,
      currentUser.businessId,
    );
  }
}
