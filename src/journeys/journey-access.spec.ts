import { UserType } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { JourneysService } from './journeys.service';
import { JourneySummaryService } from './services/journey-summary.service';
import { JourneysController } from './journeys.controller';
import {
  ADMIN_EXTRA_PERMISSIONS,
  Permission,
} from 'src/permissions/permissions';
import { CancelJourneyDto } from './dtos/transition-journey.dto';
const actor = {
  id: 7,
  businessId: 3,
  type: UserType.InternationalDriver,
  isAdmin: false,
  isSuperAdmin: false,
};
const journey = {
  id: 11,
  businessId: 3,
  isArchived: false,
  closedAt: null,
  driverProfiles: [{ id: 9, userId: 9 }],
};
describe('journey management authority', () => {
  it.each([
    { ...actor, type: UserType.Manager },
    { ...actor, isAdmin: true },
    { ...actor, isSuperAdmin: true },
  ])(
    'allows management accounts to change another driver journey',
    async (user) => {
      const service: any = Object.create(JourneysService.prototype);
      service.findOne = jest.fn().mockResolvedValue(journey);
      service.findDriverProfileForUser = jest.fn();
      expect(await service.findWritableJourneyForUser(11, user)).toBe(journey);
      expect(service.findDriverProfileForUser).not.toHaveBeenCalled();
      const summary: any = new JourneySummaryService({} as any);
      const tx = {
        journey: { findFirst: jest.fn().mockResolvedValue(journey) },
      };
      expect(await summary.accessibleJourney(tx, 11, user, true)).toBe(journey);
    },
  );
  it('still prevents ordinary drivers from changing or closing unassigned journeys', async () => {
    const service: any = Object.create(JourneysService.prototype);
    service.findOne = jest.fn().mockResolvedValue(journey);
    service.findDriverProfileForUser = jest.fn().mockResolvedValue({ id: 7 });
    await expect(service.findWritableJourneyForUser(11, actor)).rejects.toThrow(
      'assigned journeys',
    );
    const summary: any = new JourneySummaryService({} as any);
    await expect(
      summary.accessibleJourney(
        { journey: { findFirst: jest.fn().mockResolvedValue(journey) } },
        11,
        actor,
        true,
      ),
    ).rejects.toThrow('assigned journeys');
  });
  it.each([{ closedAt: new Date() }, { isArchived: true }])(
    'keeps closed and archived records read-only',
    async (state) => {
      const service: any = Object.create(JourneysService.prototype);
      service.findOne = jest.fn().mockResolvedValue({ ...journey, ...state });
      await expect(
        service.findWritableJourneyForUser(11, { ...actor, isAdmin: true }),
      ).rejects.toThrow('cannot be changed');
    },
  );
  it('grants admin lifecycle permissions independently of their base user type', () => {
    expect(ADMIN_EXTRA_PERMISSIONS).toEqual(
      expect.arrayContaining([
        Permission.JOURNEY_CREATE,
        Permission.JOURNEY_START,
        Permission.JOURNEY_COMPLETE,
        Permission.JOURNEY_UPDATE,
      ]),
    );
  });
  it('validates superadmin business overrides without changing the authenticated actor', async () => {
    const service: any = { startJourney: jest.fn().mockResolvedValue(journey) };
    const controller = new JourneysController(service, {} as any);
    const user: any = Object.freeze({ ...actor, isSuperAdmin: true });
    const body = { expectedUpdatedAt: '2026-12-08T10:00:00Z' };
    await controller.startJourney(user, 11, body, '4');
    expect(service.startJourney).toHaveBeenCalledWith(
      11,
      body,
      expect.objectContaining({ id: 7, businessId: 4 }),
    );
    expect(user.businessId).toBe(3);
    expect(() =>
      controller.startJourney(
        { ...actor, type: UserType.Manager } as any,
        11,
        body,
        '4',
      ),
    ).toThrow();
  });
  it('rejects blank cancellation/correction reasons at the API boundary', async () => {
    const value = plainToInstance(CancelJourneyDto, {
      expectedUpdatedAt: '2026-12-08T10:00:00Z',
      reason: '   ',
    });
    expect(
      (await validate(value)).some((error) => error.property === 'reason'),
    ).toBe(true);
  });
});
