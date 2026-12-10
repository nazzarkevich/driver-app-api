import { DeliveryPdfService } from './delivery-pdf.service';

describe('delivery PDF generation', () => {
  it('embeds Ukrainian fonts and paginates long rows plus empty list sections', async () => {
    const parcel: any = {
      id: 1,
      recipientName: 'Ольга Дорошенко',
      recipientPhone: '+380675521840',
      trackingNumber: 'UK331211',
      address: 'Львів, довга назва вулиці. '.repeat(180),
      region: 'Львівська',
      places: 1,
      weightKg: 4.2,
      outstandingAmount: '1250.00',
      currency: 'UAH',
      paymentStatus: 'PartiallyPaid',
    };
    const totals = {
      parcelCount: 1,
      places: 1,
      weightKg: 4.2,
      outstanding: [{ currency: 'UAH', amount: '1250.00' }],
      hasUnknownBalance: false,
    };
    const buffer = await new DeliveryPdfService().render({
      journey: {
        journeyNumber: 'TEST-11',
        departureDate: new Date('2026-12-10T12:00:00Z'),
        startCountry: { isoCode: 'GB', name: 'UK' },
        endCountry: { isoCode: 'UA', name: 'Ukraine' },
      },
      sections: [
        {
          ...totals,
          name: 'Львів і область',
          responsible: { name: 'Ірина Ткачук' },
          parcels: [parcel],
        },
        { ...totals, name: 'Не розподілено', responsible: null, parcels: [] },
      ],
    });
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    const raw = buffer.toString('latin1');
    expect((raw.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(2);
    expect(raw).toContain('/FontFile2');
    expect(raw).toContain('%%EOF');
  });
  it('adds page footers without producing extra blank pages', async () => {
    const empty = {
      parcelCount: 0,
      places: 0,
      weightKg: 0,
      outstanding: [],
      hasUnknownBalance: false,
      responsible: null,
      parcels: [],
    };
    const buffer = await new DeliveryPdfService().render({
      journey: {
        journeyNumber: 'TEST-EMPTY',
        departureDate: new Date('2026-12-10T12:00:00Z'),
        startCountry: { isoCode: 'GB', name: 'UK' },
        endCountry: { isoCode: 'UA', name: 'Ukraine' },
      },
      sections: [
        { ...empty, name: 'Львів' },
        { ...empty, name: 'Не розподілено' },
      ],
    });
    expect(
      (buffer.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length,
    ).toBe(2);
  });
});
