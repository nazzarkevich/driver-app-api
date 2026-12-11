import { JourneysController } from './journeys.controller';
import { staffActor } from '../test/staff-actor';

describe('journey summary business boundary', () => {
  it('reads the summary in the authenticated company', async () => {
    const summary = jest.fn().mockResolvedValue({ journeyId: 12 });
    const controller = new JourneysController({} as any, { summary } as any);
    await expect(controller.getSummary(staffActor, 12)).resolves.toEqual({
      journeyId: 12,
    });
    expect(summary).toHaveBeenCalledWith(12, staffActor);
  });
  it('does not pass another business through an ordinary admin request', async () => {
    const summary = jest.fn();
    const controller = new JourneysController({} as any, { summary } as any);
    expect(() =>
      controller.getSummary({ ...staffActor, isAdmin: true }, 12, '20'),
    ).toThrow();
    expect(summary).not.toHaveBeenCalled();
  });
  it('allows a validated superadmin scope while preserving the actor identity', async () => {
    const summary = jest.fn().mockResolvedValue({ journeyId: 12 });
    const controller = new JourneysController({} as any, { summary } as any);
    const actor = Object.freeze({ ...staffActor, isSuperAdmin: true });
    await controller.getSummary(actor, 12, '20');
    expect(summary).toHaveBeenCalledWith(12, { ...actor, businessId: 20 });
    expect(actor.businessId).toBe(3);
  });
});
