import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Param,
  Query,
  Req,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from 'src/decorators/public.decorator';
import { CustomerPhonePortalService } from '../auth/customer-phone-portal.service';
import {
  accessCookie,
  readCookie,
  requirePortalOrigin,
} from '../auth/portal-cookies';
import { MemberScope, MembersService, ParcelQuery } from './members.service';

type MemberRequest = Request & { member: MemberScope };

@Injectable()
class MemberGuard implements CanActivate {
  constructor(private readonly auth: CustomerPhonePortalService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<MemberRequest>();
    requirePortalOrigin(request);
    const { businessId, customerProfileId } = await this.auth.memberSession(
      readCookie(request, accessCookie),
    );
    if (!businessId || !customerProfileId) throw new UnauthorizedException();
    request.member = { businessId, customerProfileId };
    return true;
  }
}

// Replace the staff bearer-token guards with customer cookie authentication.
@Public()
@UseGuards(MemberGuard)
@Controller('members')
export class MembersController {
  constructor(private readonly service: MembersService) {}

  @Get('home')
  home(@Req() request: MemberRequest) {
    return this.service.home(request.member);
  }

  @Get('parcels')
  parcels(@Req() request: MemberRequest, @Query() query: ParcelQuery) {
    return this.service.parcels(request.member, query);
  }

  @Get('parcels/:trackingNumber')
  detail(
    @Req() request: MemberRequest,
    @Param('trackingNumber') number: string,
  ) {
    return this.service.detail(request.member, number);
  }
}
