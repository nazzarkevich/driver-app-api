import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  customerPhoneMatchesSql,
  normalizeCustomerPhone,
} from './auth/customer-phone';
const unavailable = () =>
  new ConflictException({
    code: 'CUSTOMER_PROFILE_UNAVAILABLE',
    message: 'Customer profile is unavailable or already linked',
  });
// This is an administrator-reviewed link, not phone-based self-service identity verification.
export async function prepareApprovedCustomer(
  tx: Prisma.TransactionClient,
  target: {
    id: number;
    customerProfileId?: number | null;
    firstName?: string | null;
    lastName?: string | null;
    phoneNumber?: { countryCode: string; number: string } | null;
  },
  businessId: number,
  selectedProfileId?: number,
): Promise<number> {
  if (
    target.customerProfileId &&
    selectedProfileId &&
    target.customerProfileId !== selectedProfileId
  )
    throw unavailable();
  const profileId = target.customerProfileId ?? selectedProfileId;
  if (profileId) {
    const profile = await tx.customerProfile.findFirst({
      where: { id: profileId, businessId, isDeleted: false, isActive: true },
      include: { user: { select: { id: true } } },
    });
    if (!profile || (profile.user && profile.user.id !== target.id))
      throw unavailable();
    return profile.id;
  }
  const phone = normalizeCustomerPhone(
    target.phoneNumber?.countryCode,
    target.phoneNumber?.number,
  );
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phone.e164}, 0))::text`;
  const matches = await tx.$queryRaw<{ id: number }[]>(
    customerPhoneMatchesSql(phone, businessId),
  );
  if (matches.length)
    throw new ConflictException({
      code: 'CUSTOMER_PROFILE_REVIEW_REQUIRED',
      message:
        'Select the existing customer profile after verifying the applicant',
    });
  const contact = await tx.phone.upsert({
    where: {
      countryCode_number: {
        countryCode: phone.countryCode,
        number: phone.number,
      },
    },
    create: { countryCode: phone.countryCode, number: phone.number },
    update: {},
  });
  // CustomerProfile.phoneId is globally unique; never reuse another company's profile.
  if (
    await tx.customerProfile.findUnique({
      where: { phoneId: contact.id },
      select: { id: true },
    })
  )
    throw unavailable();
  const created = await tx.customerProfile.create({
    data: {
      businessId,
      phoneId: contact.id,
      firstName: target.firstName,
      lastName: target.lastName,
    },
  });
  return created.id;
}
