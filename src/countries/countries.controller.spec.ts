import { CountriesController } from './countries.controller';

describe('country options API', () => {
  it('returns global country options without requiring pagination', async () => {
    const options = [
      { id: 1, isoCode: 'GB' },
      { id: 2, isoCode: 'UA' },
    ];
    const findOptions = jest.fn().mockResolvedValue(options);
    const controller = new CountriesController({ findOptions } as any);
    await expect(controller.getCountryOptions()).resolves.toEqual(options);
  });
  it('propagates a failed options read rather than returning an empty success', async () => {
    const error = new Error('database unavailable');
    const controller = new CountriesController({
      findOptions: jest.fn().mockRejectedValue(error),
    } as any);
    await expect(controller.getCountryOptions()).rejects.toBe(error);
  });
});
