import {
  normalizeCustomerPhone,
  normalizeVerifiedCustomerPhone,
} from './customer-phone';
describe('canonical customer registration phone', () => {
  it.each([
    ['+380', '067 123 45 67', '+380671234567'],
    ['380', '671234567', '+380671234567'],
    ['+38', '0671234567', '+380671234567'],
    ['+380', '+380 (67) 123-45-67', '+380671234567'],
    ['00380', '00380671234567', '+380671234567'],
    ['+380', '380671234567', '+380671234567'],
    ['+44', '07700 900000', '+447700900000'],
    ['44', '7700900000', '+447700900000'],
    ['0044', '+44 (7700) 900-000', '+447700900000'],
    ['+44', '00447700900000', '+447700900000'],
    ['+44', '447700900000', '+447700900000'],
  ])('normalizes %s / %s', (country, number, expected) => {
    const normalized = normalizeCustomerPhone(country, number);
    expect(normalized.e164).toBe(expected);
    expect(normalized.countryCode + normalized.number).toBe(expected);
  });
  it.each([
    ['+44', '+380671234567'],
    ['+380', '+447700900000'],
    ['+1', '2125551234'],
    ['+44', '123'],
    ['+380', '067abc4567'],
    ['+44', '++447700900000'],
    ['+44', '0000000000'],
    ['+380', ''],
    ['+380', '671234567890'],
  ])(
    'rejects ambiguous, unsupported or invalid phones %s / %s',
    (country, number) => {
      expect(() => normalizeCustomerPhone(country, number)).toThrow();
    },
  );
  it('normalizes authoritative Supabase phone values with or without a plus', () => {
    expect(normalizeVerifiedCustomerPhone('447700900000').e164).toBe(
      '+447700900000',
    );
    expect(normalizeVerifiedCustomerPhone('+380671234567').number).toBe(
      '671234567',
    );
  });
});
