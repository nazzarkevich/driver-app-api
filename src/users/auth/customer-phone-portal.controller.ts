import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  RawBodyRequest,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Session } from '@supabase/supabase-js';
import type { CookieOptions, Request, Response } from 'express';
import { Public } from 'src/decorators/public.decorator';
import { SuperAdminGuard } from 'src/guards/super-admin.guard';
import {
  CurrentUser,
  UserRequestType,
} from '../decorators/current-user.decorator';
import { CustomerPhonePortalService } from './customer-phone-portal.service';

const accessCookie = '__Host-solovey-access';
const refreshCookie = '__Host-solovey-refresh';
const cookie: CookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: 'strict',
  path: '/',
};

function readCookie(request: Request, name: string) {
  return request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))
    ?.slice(name.length + 1);
}

function writeSession(response: Response, session: Session) {
  response.cookie(accessCookie, session.access_token, {
    ...cookie,
    maxAge: session.expires_in * 1000,
  });
  response.cookie(refreshCookie, session.refresh_token, {
    ...cookie,
    maxAge: 30 * 24 * 60 * 60_000,
  });
}

function requirePortalOrigin(request: Request) {
  if (
    !process.env.CUSTOMER_PHONE_PORTAL_ORIGIN ||
    request.get('origin') !== process.env.CUSTOMER_PHONE_PORTAL_ORIGIN
  )
    throw new ForbiddenException();
}

@Controller('auth/customer/phone')
export class CustomerPhonePortalController {
  constructor(private readonly service: CustomerPhonePortalService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    const { user, session } = await this.service.signInWithPassword(
      body?.country,
      body?.phone,
      body?.password,
      request.ip,
    );
    writeSession(response, session);
    return { user };
  }

  @Public()
  @Post('password')
  @HttpCode(204)
  async setPassword(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    const session = await this.service.setPassword(
      readCookie(request, accessCookie),
      body?.password,
      readCookie(request, refreshCookie),
    );
    writeSession(response, session);
  }

  @Public()
  @Post('start')
  @HttpCode(200)
  start(@Body() body: Record<string, unknown>, @Req() request: Request) {
    requirePortalOrigin(request);
    return this.service.start(body?.country, body?.phone, request.ip);
  }

  @Public()
  @Post('verify')
  @HttpCode(200)
  async verify(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    const { user, session, canSetPassword } = await this.service.verify(
      body?.challengeId,
      body?.code,
      request.ip,
    );
    writeSession(response, session);
    return user
      ? {
          status: 'signedIn',
          canSetPassword,
          user: {
            id: user.id,
            firstName: user.firstName,
            lastName: user.lastName,
          },
        }
      : { status: 'needsRegistration', canSetPassword };
  }

  @Public()
  @Post('register')
  @HttpCode(200)
  async register(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    const { user, session } = await this.service.enroll(
      readCookie(request, accessCookie),
      body?.firstName,
      body?.lastName,
      body?.email,
      body?.password,
      readCookie(request, refreshCookie),
    );
    writeSession(response, session);
    return {
      user: { id: user.id, firstName: user.firstName, lastName: user.lastName },
    };
  }

  @Public()
  @Post('session')
  @HttpCode(200)
  session(@Req() request: Request) {
    requirePortalOrigin(request);
    return this.service.session(readCookie(request, accessCookie));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    const { user, session } = await this.service.refresh(
      readCookie(request, refreshCookie),
    );
    writeSession(response, session);
    return { user };
  }

  @Public()
  @Post('sign-out')
  @HttpCode(204)
  async signOut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePortalOrigin(request);
    response.clearCookie(accessCookie, cookie);
    response.clearCookie(refreshCookie, cookie);
    await this.service.signOut(
      readCookie(request, accessCookie),
      readCookie(request, refreshCookie),
    );
  }

  @Public()
  @Post('send-sms-hook')
  @HttpCode(200)
  hook(@Req() request: RawBodyRequest<Request>) {
    return this.service.sendHook(request.rawBody, request.headers);
  }

  @Public()
  @Post('delivery-status')
  @HttpCode(200)
  deliveryStatus(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
  ) {
    requirePortalOrigin(request);
    return this.service.deliveryStatus(body?.challengeId);
  }

  @Public()
  @Post('prelude-delivery-hook')
  @HttpCode(204)
  preludeDeliveryHook(@Req() request: RawBodyRequest<Request>) {
    return this.service.recordDeliveryAttempt(
      request.rawBody,
      request.get('x-webhook-signature'),
    );
  }

  @Post('link-approval/:profileId')
  @HttpCode(204)
  @UseGuards(SuperAdminGuard)
  approveLink(
    @Param('profileId', ParseIntPipe) profileId: number,
    @CurrentUser() actor: UserRequestType,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.approveLink(
      profileId,
      body?.country,
      body?.phone,
      actor.id,
      body?.reason,
    );
  }
}
