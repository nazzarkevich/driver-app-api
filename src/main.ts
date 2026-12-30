// import * as fs from 'fs';
import { NestFactory, Reflector } from '@nestjs/core';
import {
  SwaggerModule,
  DocumentBuilder,
  SwaggerDocumentOptions,
} from '@nestjs/swagger';
import {
  ClassSerializerInterceptor,
  HttpException,
  HttpStatus,
  Logger,
  ValidationError,
  ValidationPipe,
} from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

import { AppModule } from './app.module';
import { serverPort, swaggerEnabled } from './runtime-options';
import { createCorsOptions } from './cors.config';
import { getAllConstraints, getCustomValidationError } from '../utils';
import { HttpExceptionFilter } from './exception-filters/http-exception.fiter';

async function bootstrap() {
  // const httpsOptions = {
  //   key: fs.readFileSync('./privkey.pem'),
  //   cert: fs.readFileSync('./fullchain.pem'),
  // };
  // const app = await NestFactory.create(AppModule, { httpsOptions });
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const defaultCors = createCorsOptions(process.env.CORS_ALLOWED_ORIGINS);
  const portalOrigin = process.env.CUSTOMER_PHONE_PORTAL_ORIGIN;
  app.enableCors((request: Request, callback) => {
    const portalRoute =
      /^\/members\/(home|parcels(?:\/[^/]+)?)\/?$/.test(request.path) ||
      /^\/auth\/customer\/phone\/(login|password|start|verify|register|session|refresh|sign-out|delivery-status)\/?$/.test(
        request.path,
      );
    callback(
      null,
      portalRoute && portalOrigin
        ? { ...createCorsOptions(portalOrigin), credentials: true }
        : defaultCors,
    );
  });
  const loggerInstance = app.get(Logger);
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app
      .getHttpAdapter()
      .getInstance()
      .set(
        'trust proxy',
        /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy,
      );
  }

  // A conditional 304 can revive headers from an older cached response,
  // including the legacy X-New-*-Token headers. Always send a fresh response.
  app.getHttpAdapter().getInstance().disable('etag');
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  if (swaggerEnabled(process.env)) {
    const config = new DocumentBuilder()
      .setTitle('Driver API')
      .setDescription('Driver API description')
      .setVersion('1.0')
      .build();
    const options: SwaggerDocumentOptions = {
      operationIdFactory: (controllerKey: string, methodKey: string) =>
        methodKey,
    };
    const document = SwaggerModule.createDocument(app, config, options);

    SwaggerModule.setup('api', app, document);
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
      exceptionFactory: (errors: ValidationError[]) =>
        new HttpException(
          getCustomValidationError(getAllConstraints(errors)),
          HttpStatus.BAD_REQUEST,
        ),
    }),
  );

  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  app.useGlobalFilters(new HttpExceptionFilter(loggerInstance));

  await app.listen(serverPort(process.env));
}

bootstrap();
