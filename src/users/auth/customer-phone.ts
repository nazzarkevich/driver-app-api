import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export type CustomerPhone = {
  countryCode: '+44' | '+380';
  number: string;
  e164: string;
};
const invalidPhone = () =>
  new BadRequestException({
    code: 'CUSTOMER_PHONE_INVALID',
    message: 'Invalid customer phone number',
  });

export function normalizeCustomerPhone(
  countryInput: string,
  numberInput: string,
): CustomerPhone {
  if (
    typeof countryInput !== 'string' ||
    typeof numberInput !== 'string' ||
    !/^\+?[\d\s().-]+$/.test(countryInput.trim()) ||
    !/^\+?[\d\s().-]+$/.test(numberInput.trim())
  )
    throw invalidPhone();
  let country = countryInput.replace(/\D/g, '').replace(/^00/, '');
  if (country === '38') country = '380';
  if (country !== '44' && country !== '380') throw invalidPhone();
  const length = country === '44' ? 10 : 9;
  let number = numberInput.replace(/\D/g, '');
  if (numberInput.trim().startsWith('+') || number.startsWith('00')) {
    number = number.replace(/^00/, '');
    if (!number.startsWith(country)) throw invalidPhone();
    number = number.slice(country.length);
  } else if (
    number.length === length + country.length &&
    number.startsWith(country)
  ) {
    number = number.slice(country.length);
  }
  if (number.startsWith('0') && number.length === length + 1)
    number = number.slice(1);
  if (!new RegExp(`^[1-9][0-9]{${length - 1}}$`).test(number))
    throw invalidPhone();
  return {
    countryCode: `+${country}`,
    number,
    e164: `+${country}${number}`,
  } as CustomerPhone;
}

export function normalizeVerifiedCustomerPhone(value: string): CustomerPhone {
  if (typeof value !== 'string' || !/^\+?[\d\s().-]+$/.test(value.trim()))
    throw invalidPhone();
  const digits = value.replace(/\D/g, '').replace(/^00/, '');
  const country = digits.startsWith('380')
    ? '+380'
    : digits.startsWith('44')
      ? '+44'
      : undefined;
  if (!country) throw invalidPhone();
  return normalizeCustomerPhone(country, `+${digits}`);
}

// Match historical formatting without modifying shipping contacts or shared Phone rows.
export function customerPhoneMatchesSql(
  phone: CustomerPhone,
  businessId: number,
) {
  const country = Prisma.sql`CASE WHEN regexp_replace(ph."countryCode", '[^0-9]', '', 'g') IN ('38', '0038') THEN '380' ELSE regexp_replace(regexp_replace(ph."countryCode", '[^0-9]', '', 'g'), '^00', '') END`;
  const digits = Prisma.sql`regexp_replace(ph.number, '[^0-9]', '', 'g')`;
  const full = Prisma.sql`CASE
    WHEN ${digits} LIKE '00%' THEN substring(${digits} FROM 3)
    WHEN ph.number ~ '^[[:space:]]*[+]' THEN ${digits}
    WHEN ${digits} ~ '^(44[0-9]{10}|380[0-9]{9})$' THEN ${digits}
    ELSE ${country} || regexp_replace(${digits}, '^0', '') END`;
  return Prisma.sql`SELECT cp.id FROM "CustomerProfile" cp JOIN "Phone" ph ON ph.id = cp."phoneId"
    WHERE cp."businessId" = ${businessId}
      AND ph."countryCode" ~ '^[[:space:]]*[+]?[0-9[:space:]().-]+$'
      AND ph.number ~ '^[[:space:]]*[+]?[0-9[:space:]().-]+$'
      AND ${country} = ${phone.countryCode.slice(1)} AND ${full} = ${phone.e164.slice(1)}
    ORDER BY cp.id LIMIT 2 FOR UPDATE OF cp`;
}
