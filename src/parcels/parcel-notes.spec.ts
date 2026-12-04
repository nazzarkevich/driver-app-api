import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryStatus, UserType } from '@prisma/client';
import { Permission, ROLE_PERMISSIONS } from '../permissions/permissions';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ParcelsService } from './parcels.service';
import { CreateParcelNoteDto } from './dtos/create-parcel-note.dto';

function setup(overrides: Record<string, unknown> = {}) {
  const parcel = {
    id: 18,
    businessId: 3,
    isArchived: false,
    deliveryStatus: DeliveryStatus.InTransit,
    ...overrides,
  };
  const created = {
    id: 1,
    content: 'Note',
    parcelId: 18,
    userId: 7,
    user: { firstName: 'Olena', lastName: 'Koval' },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const tx = {
    parcelNote: { create: jest.fn().mockResolvedValue(created) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const service: any = Object.create(ParcelsService.prototype);
  service.validateBusinessAccess = jest.fn();
  service.prismaService = {
    parcel: { findUnique: jest.fn().mockResolvedValue(parcel) },
    $transaction: jest.fn(async (action) => action(tx)),
  };
  return { service, tx };
}

describe('parcel note creation', () => {
  it.each(Object.values(DeliveryStatus))(
    'adds notes to unarchived %s parcels and records an audit event',
    async (deliveryStatus) => {
      const { service, tx } = setup({ deliveryStatus });
      const note = await service.addNote(18, '  Note  ', 7, 3);
      expect(note.userId).toBe(7);
      expect(tx.parcelNote.create).toHaveBeenCalledWith({
        data: { content: 'Note', parcelId: 18, userId: 7 },
        include: { user: true },
      });
      expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
      expect(service.validateBusinessAccess).toHaveBeenCalledWith(3);
    },
  );
  it('rejects archived and cross-business parcels without writing', async () => {
    for (const [overrides, error] of [
      [{ isArchived: true }, ConflictException],
      [{ businessId: 9 }, NotFoundException],
    ] as const) {
      const { service, tx } = setup(overrides);
      await expect(service.addNote(18, 'Note', 7, 3)).rejects.toBeInstanceOf(
        error,
      );
      expect(tx.parcelNote.create).not.toHaveBeenCalled();
    }
  });
  it.each(['   ', 'x'.repeat(1001)])(
    'rejects invalid note content',
    async (content) => {
      const { service, tx } = setup();
      await expect(service.addNote(18, content, 7, 3)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(tx.parcelNote.create).not.toHaveBeenCalled();
    },
  );
  it('trims and validates the HTTP DTO', async () => {
    const valid = plainToInstance(CreateParcelNoteDto, { content: '  Note  ' });
    expect(valid.content).toBe('Note');
    expect(await validate(valid)).toHaveLength(0);
    for (const content of ['  ', 'x'.repeat(1001), 42]) {
      expect(
        (await validate(plainToInstance(CreateParcelNoteDto, { content })))
          .length,
      ).toBeGreaterThan(0);
    }
  });
});

describe('driver note deletion', () => {
  it('grants international drivers the deletion permission', () => {
    expect(ROLE_PERMISSIONS[UserType.InternationalDriver]).toContain(
      Permission.PARCEL_NOTE_DELETE,
    );
  });
  it('deletes only notes owned by the actor in the same business', async () => {
    for (const [ownerId, businessId, allowed] of [
      [7, 3, true],
      [8, 3, false],
      [7, 9, false],
    ] as const) {
      const { service } = setup();
      const remove = jest.fn().mockResolvedValue({});
      const audit = jest.fn().mockResolvedValue({});
      service.prismaService.parcelNote = {
        findUnique: jest.fn().mockResolvedValue({
          id: 1,
          parcelId: 18,
          userId: ownerId,
          parcel: { businessId },
        }),
      };
      service.prismaService.$transaction = jest.fn(async (action) =>
        action({ parcelNote: { delete: remove }, auditLog: { create: audit } }),
      );
      const result = service.deleteNote(1, 7, 3);
      if (allowed) {
        await result;
        expect(remove).toHaveBeenCalledWith({ where: { id: 1 } });
        expect(audit).toHaveBeenCalledTimes(1);
      } else {
        await expect(result).rejects.toBeInstanceOf(NotFoundException);
        expect(remove).not.toHaveBeenCalled();
      }
    }
  });
});
