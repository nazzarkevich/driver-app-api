import { CountriesService } from './countries.service';

describe('country registry results', () => {
  it('keeps sorted country options usable without paginated list metadata', async () => {
    const rows = [{ id: 1, name: 'Ukraine', isoCode: 'UA' }];
    const findMany = jest.fn().mockResolvedValue(rows);
    const result = await new CountriesService({
      country: { findMany },
    } as any).findOptions();
    expect(result).toMatchObject(rows);
    expect(findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } });
  });
  it('preserves server pagination when returning country DTOs', async () => {
    const withPages = jest
      .fn()
      .mockResolvedValue([
        [{ id: 2, isoCode: 'GB' }],
        { currentPage: 2, pageCount: 3, totalCount: 31 },
      ]);
    const service = new CountriesService({
      paginated: { country: { paginate: () => ({ withPages }) } },
    } as any);
    await expect(service.findAll(2)).resolves.toMatchObject({
      items: [{ id: 2, isoCode: 'GB' }],
      currentPage: 2,
      pageCount: 3,
      totalCount: 31,
    });
    expect(withPages).toHaveBeenCalledWith({ page: 2 });
  });
});
