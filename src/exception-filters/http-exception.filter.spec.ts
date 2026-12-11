import { BadRequestException } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.fiter';

describe('HTTP error log privacy', () => {
  it.each([
    ['/auth/login', '/auth/login'],
    ['/public/tracking/private-token', '/public/tracking/:token'],
    ['/parcels/12', '/parcels/:id'],
    ['/address-search/private-place', '/address-search/:id'],
  ])(
    'logs route and status without URL secrets or exception payloads: %s',
    (path, route) => {
      const error = jest.fn();
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const filter = new HttpExceptionFilter({ error } as any);
      const exception = new BadRequestException('private-error-detail');
      filter.catch(exception, {
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'POST',
            path,
            route: { path: route },
            originalUrl: `${path}?token=private-query`,
          }),
          getResponse: () => response,
        }),
      } as any);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).not.toMatch(/private-/);
      expect(error.mock.calls[0][0]).toContain('400');
      expect(response.status).toHaveBeenCalledWith(400);
      expect(response.json.mock.calls[0][0].errorDetails).toEqual(
        exception.getResponse(),
      );
    },
  );

  it('does not log unmatched paths supplied by callers', () => {
    const error = jest.fn();
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    new HttpExceptionFilter({ error } as any).catch(new BadRequestException(), {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          path: '/private-secret',
          originalUrl: '/private-secret',
        }),
        getResponse: () => response,
      }),
    } as any);
    expect(error.mock.calls[0][0]).toContain('/[unmatched]');
    expect(error.mock.calls[0][0]).not.toContain('private-secret');
  });
});
