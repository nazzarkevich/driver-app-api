import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permissions } from 'src/decorators/permissions.decorator';
import { Permission } from 'src/permissions/permissions';
import {
  CurrentUser,
  UserRequestType,
} from 'src/users/decorators/current-user.decorator';
import {
  AssignDeliveryParcelsDto,
  DeliveryPageQuery,
  DeliveryRevisionDto,
  ResolveDeliverySelectionDto,
  SaveDeliveryListDto,
} from './contracts';
import {
  DeliveryListsService,
  positiveDeliveryId,
} from './delivery-lists.service';
import { DeliveryPdfService } from './delivery-pdf.service';

@ApiTags('Journey delivery lists')
@Controller('journeys/:journeyId/delivery-lists')
export class DeliveryListsController {
  constructor(
    private readonly service: DeliveryListsService,
    private readonly pdf: DeliveryPdfService,
  ) {}
  @Get()
  @Permissions(Permission.JOURNEY_READ)
  lists(
    @Param('journeyId') id: string,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.lists(positiveDeliveryId(id), actor, business);
  }
  @Get('responsible-options')
  @Permissions(Permission.JOURNEY_UPDATE)
  staff(
    @Param('journeyId') id: string,
    @Query() query: DeliveryPageQuery,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.staff(positiveDeliveryId(id), actor, query, business);
  }
  @Get('candidates')
  @Permissions(Permission.JOURNEY_READ)
  candidates(
    @Param('journeyId') id: string,
    @Query() query: DeliveryPageQuery,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.parcels(
      positiveDeliveryId(id),
      undefined,
      query,
      actor,
      business,
    );
  }
  @Post('selection')
  @HttpCode(200)
  @Permissions(Permission.JOURNEY_READ)
  selection(
    @Param('journeyId') id: string,
    @Body() body: ResolveDeliverySelectionDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.selection(
      positiveDeliveryId(id),
      body.parcelIds,
      actor,
      business,
    );
  }
  @Post('assignments')
  @HttpCode(204)
  @Permissions(Permission.JOURNEY_UPDATE)
  assign(
    @Param('journeyId') id: string,
    @Body() body: AssignDeliveryParcelsDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.assign(positiveDeliveryId(id), body, actor, business);
  }
  @Post()
  @Permissions(Permission.JOURNEY_UPDATE)
  create(
    @Param('journeyId') id: string,
    @Body() body: SaveDeliveryListDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.save(
      positiveDeliveryId(id),
      undefined,
      body,
      actor,
      business,
    );
  }
  @Get('pdf')
  @ApiProduces('application/pdf')
  @Permissions(Permission.JOURNEY_READ)
  allPdf(
    @Param('journeyId') id: string,
    @CurrentUser() actor: UserRequestType,
    @Res({ passthrough: true }) response: Response,
    @Query('businessId') business?: string,
  ) {
    return this.export(
      positiveDeliveryId(id),
      undefined,
      actor,
      response,
      business,
    );
  }
  @Get(':listId/parcels')
  @Permissions(Permission.JOURNEY_READ)
  parcels(
    @Param('journeyId') id: string,
    @Param('listId') list: string,
    @Query() query: DeliveryPageQuery,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.parcels(
      positiveDeliveryId(id),
      list === 'unassigned' ? null : positiveDeliveryId(list),
      query,
      actor,
      business,
    );
  }
  @Get(':listId/pdf')
  @ApiProduces('application/pdf')
  @Permissions(Permission.JOURNEY_READ)
  listPdf(
    @Param('journeyId') id: string,
    @Param('listId') list: string,
    @CurrentUser() actor: UserRequestType,
    @Res({ passthrough: true }) response: Response,
    @Query('businessId') business?: string,
  ) {
    return this.export(
      positiveDeliveryId(id),
      list === 'unassigned' ? null : positiveDeliveryId(list),
      actor,
      response,
      business,
    );
  }
  @Put(':listId')
  @Permissions(Permission.JOURNEY_UPDATE)
  update(
    @Param('journeyId') id: string,
    @Param('listId') list: string,
    @Body() body: SaveDeliveryListDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.save(
      positiveDeliveryId(id),
      positiveDeliveryId(list),
      body,
      actor,
      business,
    );
  }
  @Delete(':listId')
  @HttpCode(204)
  @Permissions(Permission.JOURNEY_UPDATE)
  remove(
    @Param('journeyId') id: string,
    @Param('listId') list: string,
    @Body() body: DeliveryRevisionDto,
    @CurrentUser() actor: UserRequestType,
    @Query('businessId') business?: string,
  ) {
    return this.service.remove(
      positiveDeliveryId(id),
      positiveDeliveryId(list),
      body.expectedRevision,
      actor,
      business,
    );
  }
  private async export(
    id: number,
    listId: number | null | undefined,
    actor: UserRequestType,
    response: Response,
    business?: string,
  ) {
    const buffer = await this.pdf.render(
      await this.service.pdfData(id, listId, actor, business),
    );
    response.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="journey-${id}-${listId === undefined ? 'delivery-lists' : `list-${listId ?? 'unassigned'}`}.pdf"`,
    });
  }
}
