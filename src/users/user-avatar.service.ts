import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharpModule = require('sharp');
import type SharpFactory from 'sharp';
// The legacy TS resolver reads ESM declarations; Node receives the callable CommonJS export.
const sharp = sharpModule as unknown as typeof SharpFactory;
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import { AuditService } from 'src/audit/audit.service';
import { AuditAction } from '@prisma/client';
import { UserDto } from './dtos/user.dto';
import type { UserRequestType } from './decorators/current-user.decorator';
export const AVATAR_BUCKET = 'user-avatars';
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const URI = `supabase://${AVATAR_BUCKET}/`;
export interface AvatarUpload {
  buffer: Buffer;
  size: number;
  mimetype: string;
}
const profileInclude = {
  phoneNumber: true,
  business: true,
  driverProfile: true,
  courierProfile: true,
  imageUrl: true,
} as const;
@Injectable()
export class UserAvatarService {
  private readonly logger = new Logger(UserAvatarService.name);
  private bucketReady?: Promise<void>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly audit: AuditService,
  ) {}
  private path(url: string | undefined, userId: number, businessId: number) {
    const prefix = `${URI}${businessId}/${userId}/`;
    if (!url?.startsWith(prefix)) return null;
    const filename = url.slice(prefix.length);
    if (!/^[a-f0-9-]{36}\.webp$/.test(filename)) return null;
    return `${businessId}/${userId}/${filename}`;
  }
  async urlFor(
    url: string,
    userId: number,
    businessId: number,
  ): Promise<string | null> {
    const path = this.path(url, userId, businessId);
    if (!path) return null;
    try {
      return await this.signedUrl(path);
    } catch {
      this.logger.warn('Could not sign profile picture');
      return null;
    }
  }
  private async signedUrl(path: string) {
    const result = await this.supabase.client.storage
      .from(AVATAR_BUCKET)
      .createSignedUrl(path, 3600);
    if (result.error || !result.data?.signedUrl)
      throw new ServiceUnavailableException({
        code: 'AVATAR_STORAGE_UNAVAILABLE',
        message: 'Profile picture storage unavailable',
      });
    return result.data.signedUrl;
  }
  async ensureBucket() {
    this.bucketReady ??= this.prepareBucket().catch((error) => {
      this.bucketReady = undefined;
      throw error;
    });
    return this.bucketReady;
  }
  private async prepareBucket() {
    const storage = this.supabase.client.storage;
    let bucket = await storage.getBucket(AVATAR_BUCKET);
    if (bucket.error && String(bucket.error.statusCode) === '404') {
      const created = await storage.createBucket(AVATAR_BUCKET, {
        public: false,
        fileSizeLimit: MAX_AVATAR_BYTES,
        allowedMimeTypes: ['image/webp'],
      });
      if (created.error && String(created.error.statusCode) !== '409')
        throw new ServiceUnavailableException(
          'Profile picture storage unavailable',
        );
      bucket = await storage.getBucket(AVATAR_BUCKET);
    }
    if (bucket.error || !bucket.data || bucket.data.public)
      throw new ServiceUnavailableException(
        'Private profile picture storage unavailable',
      );
  }
  async upload(actor: UserRequestType, file: AvatarUpload | undefined) {
    if (!file || !file.buffer?.length)
      throw new BadRequestException({
        code: 'AVATAR_INVALID_IMAGE',
        message: 'Image required',
      });
    if (file.buffer.length > MAX_AVATAR_BYTES)
      throw new BadRequestException({
        code: 'AVATAR_INVALID_IMAGE',
        message: 'Image too large',
      });
    const owner = await this.prisma.user.findFirst({
      where: { id: actor.id, businessId: actor.businessId, isDeleted: false },
      include: { imageUrl: true },
    });
    if (!owner) throw new NotFoundException('User not found');
    let image: Buffer;
    try {
      const parsed = sharp(file.buffer, {
        limitInputPixels: 36_000_000,
        failOn: 'error',
      });
      const metadata = await parsed.metadata();
      const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[
        metadata.format
      ];
      if (!mime || mime !== file.mimetype || metadata.pages > 1)
        throw new Error('Unsupported image');
      image = await parsed
        .rotate()
        .resize(512, 512, { fit: 'cover', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new BadRequestException({
        code: 'AVATAR_INVALID_IMAGE',
        message: 'Invalid JPEG, PNG or WebP image',
      });
    }
    await this.ensureBucket();
    const path = `${actor.businessId}/${actor.id}/${randomUUID()}.webp`;
    const uploaded = await this.supabase.client.storage
      .from(AVATAR_BUCKET)
      .upload(path, image, {
        contentType: 'image/webp',
        cacheControl: '3600',
        upsert: false,
      });
    if (uploaded.error)
      throw new ServiceUnavailableException({
        code: 'AVATAR_STORAGE_UNAVAILABLE',
        message: 'Profile picture upload failed',
      });
    let updated: UserDto;
    try {
      const avatarUrl = await this.signedUrl(path);
      const result = await this.prisma.$transaction(async (tx) => {
        const record = await tx.image.create({ data: { url: URI + path } });
        const changed = await tx.user.updateMany({
          where: {
            id: actor.id,
            businessId: actor.businessId,
            isDeleted: false,
            imageId: owner.imageId,
          },
          data: { imageId: record.id },
        });
        if (changed.count !== 1)
          throw new ConflictException({
            code: 'AVATAR_CONFLICT',
            message: 'Profile picture changed concurrently',
          });
        return tx.user.findFirstOrThrow({
          where: {
            id: actor.id,
            businessId: actor.businessId,
            isDeleted: false,
          },
          include: profileInclude,
        });
      });
      updated = new UserDto({ ...result, avatarUrl });
    } catch (error) {
      await this.removeObject(path);
      throw error;
    }
    await this.cleanup(owner.imageUrl, actor);
    await this.auditChange(actor);
    return updated;
  }
  async remove(actor: UserRequestType) {
    const owner = await this.prisma.user.findFirst({
      where: { id: actor.id, businessId: actor.businessId, isDeleted: false },
      include: { imageUrl: true },
    });
    if (!owner) throw new NotFoundException('User not found');
    const result = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.user.updateMany({
        where: {
          id: actor.id,
          businessId: actor.businessId,
          isDeleted: false,
          imageId: owner.imageId,
        },
        data: { imageId: null },
      });
      if (changed.count !== 1)
        throw new ConflictException({
          code: 'AVATAR_CONFLICT',
          message: 'Profile picture changed concurrently',
        });
      return tx.user.findFirstOrThrow({
        where: { id: actor.id, businessId: actor.businessId, isDeleted: false },
        include: profileInclude,
      });
    });
    await this.cleanup(owner.imageUrl, actor);
    await this.auditChange(actor);
    return new UserDto({ ...result, avatarUrl: null });
  }
  private async cleanup(
    image: { id: number; url: string } | null,
    actor: UserRequestType,
  ) {
    if (!image) return;
    const path = this.path(image.url, actor.id, actor.businessId);
    if (!path) return;
    try {
      const removed = await this.prisma.image.deleteMany({
        where: {
          id: image.id,
          users: { none: {} },
          businesses: { none: {} },
          parcelId: null,
          vehicleId: null,
        },
      });
      if (removed.count) await this.removeObject(path);
    } catch {
      this.logger.warn('Old profile picture cleanup deferred');
    }
  }
  private async removeObject(path: string) {
    try {
      const result = await this.supabase.client.storage
        .from(AVATAR_BUCKET)
        .remove([path]);
      if (result.error)
        this.logger.warn('Profile picture object cleanup deferred');
    } catch {
      this.logger.warn('Profile picture object cleanup deferred');
    }
  }
  private async auditChange(actor: UserRequestType) {
    await this.audit.log({
      userId: actor.id,
      businessId: actor.businessId,
      action: AuditAction.UPDATE,
      entityType: 'User',
      entityId: String(actor.id),
      description: 'Updated own profile picture',
      metadata: { updatedFields: ['imageId'] },
    });
  }
}
