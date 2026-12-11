import { NotFoundException } from '@nestjs/common';
import { BusinessesService } from './businesses.service';

describe('default registration business', () => {
  const original = process.env.DEFAULT_BUSINESS_ID;
  afterEach(() => {
    if (original === undefined) delete process.env.DEFAULT_BUSINESS_ID;
    else process.env.DEFAULT_BUSINESS_ID = original;
  });
  it('uses the configured active business for new accounts', async () => {
    process.env.DEFAULT_BUSINESS_ID = '23';
    const findUnique = jest.fn().mockResolvedValue({ id: 23, isActive: true });
    const service = new BusinessesService(
      { business: { findUnique } } as any,
      {} as any,
    );
    await expect(service.getDefaultBusinessId()).resolves.toBe(23);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 23, isActive: true },
    });
  });
  it('does not silently assign a missing or inactive configured business', async () => {
    process.env.DEFAULT_BUSINESS_ID = '23';
    const service = new BusinessesService(
      { business: { findUnique: jest.fn().mockResolvedValue(null) } } as any,
      {} as any,
    );
    await expect(service.getDefaultBusinessId()).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('preserves the documented default when no override is configured', async () => {
    delete process.env.DEFAULT_BUSINESS_ID;
    const findUnique = jest.fn().mockResolvedValue({ id: 1, isActive: true });
    await expect(
      new BusinessesService(
        { business: { findUnique } } as any,
        {} as any,
      ).getDefaultBusinessId(),
    ).resolves.toBe(1);
  });
});
