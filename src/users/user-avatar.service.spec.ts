import {
  UserAvatarService,
  AVATAR_BUCKET,
  MAX_AVATAR_BYTES,
} from './user-avatar.service';
import { UsersService } from './users.service';
import { UserType } from '@prisma/client';
import type { UserRequestType } from './decorators/current-user.decorator';
const actor = {
  id: 7,
  businessId: 3,
  type: UserType.Manager,
  isAdmin: false,
  isSuperAdmin: false,
} as UserRequestType;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNwSTvjknaGAUIBACbWBdkFNpw0AAAAAElFTkSuQmCC',
  'base64',
);
function setup() {
  const owner = {
    id: 7,
    businessId: 3,
    imageId: null,
    imageUrl: null,
    firstName: 'Olena',
    lastName: 'Solovey',
    email: 'olena@example.com',
    type: UserType.Manager,
    isAdmin: false,
    isSuperAdmin: false,
    phoneNumber: null,
  };
  let stored: any = null;
  const tx = {
    image: {
      create: jest.fn(async ({ data }) => {
        stored = { id: 12, ...data };
        return stored;
      }),
    },
    user: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirstOrThrow: jest.fn(async () => ({
        ...owner,
        imageId: stored?.id ?? null,
        imageUrl: stored,
      })),
    },
  };
  const prisma = {
    user: {
      findFirst: jest.fn().mockImplementation(async () => ({ ...owner })),
    },
    image: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $transaction: jest.fn(async (fn) => fn(tx)),
  };
  const bucket = {
    upload: jest.fn().mockResolvedValue({ data: {}, error: null }),
    createSignedUrl: jest.fn().mockResolvedValue({
      data: {
        signedUrl: 'https://images.example.com/avatar.webp?token=example',
      },
      error: null,
    }),
    remove: jest.fn().mockResolvedValue({ error: null }),
  };
  const storage = {
    getBucket: jest
      .fn()
      .mockResolvedValue({ data: { public: false }, error: null }),
    createBucket: jest.fn().mockResolvedValue({ error: null }),
    from: jest.fn(() => bucket),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const avatars = new UserAvatarService(
    prisma as any,
    { client: { storage } } as any,
    audit as any,
  );
  return { owner, tx, prisma, bucket, storage, audit, avatars };
}
describe('own profile pictures', () => {
  it('transcodes an image and stores it under the authenticated account, not caller-selected IDs', async () => {
    const { avatars, prisma, tx, bucket, storage, audit } = setup();
    const user = await avatars.upload(actor, {
      buffer: png,
      size: png.length,
      mimetype: 'image/png',
    });
    expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({
      id: 7,
      businessId: 3,
      isDeleted: false,
    });
    const [path, data, options] = bucket.upload.mock.calls[0];
    expect(path).toMatch(/^3\/7\/[a-f0-9-]+\.webp$/);
    expect(data.subarray(8, 12).toString()).toBe('WEBP');
    expect(options).toMatchObject({ contentType: 'image/webp', upsert: false });
    expect(storage.from).toHaveBeenCalledWith(AVATAR_BUCKET);
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 7, businessId: 3, isDeleted: false, imageId: null },
      data: { imageId: 12 },
    });
    expect(user.avatarUrl).toMatch(/^https:/);
    expect(tx.image.create.mock.calls[0][0].data.url).toBe(
      `supabase://${AVATAR_BUCKET}/${path}`,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        businessId: 3,
        metadata: { updatedFields: ['imageId'] },
      }),
    );
  });
  it.each([
    { buffer: Buffer.from('<svg></svg>'), size: 11, mimetype: 'image/svg+xml' },
    { buffer: Buffer.from('fake image'), size: 10, mimetype: 'image/png' },
    { buffer: png, size: png.length, mimetype: 'image/jpeg' },
  ])('rejects invalid/spoofed image content before uploading', async (file) => {
    const { avatars, bucket, prisma } = setup();
    await expect(avatars.upload(actor, file)).rejects.toMatchObject({
      status: 400,
    });
    expect(bucket.upload).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects missing and oversized files', async () => {
    const { avatars, bucket } = setup();
    await expect(avatars.upload(actor, undefined)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      avatars.upload(actor, {
        buffer: Buffer.alloc(MAX_AVATAR_BYTES + 1),
        size: 1,
        mimetype: 'image/png',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(bucket.upload).not.toHaveBeenCalled();
  });
  it('removes a newly uploaded object when the profile write fails, retaining the old picture', async () => {
    const { avatars, prisma, bucket, owner } = setup();
    owner.imageId = 9;
    owner.imageUrl = {
      id: 9,
      url: `supabase://${AVATAR_BUCKET}/3/7/00000000-0000-0000-0000-000000000009.webp`,
    } as any;
    prisma.$transaction.mockRejectedValue(new Error('write failed'));
    await expect(
      avatars.upload(actor, {
        buffer: png,
        size: png.length,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow('write failed');
    expect(bucket.remove).toHaveBeenCalledWith([
      bucket.upload.mock.calls[0][0],
    ]);
    expect(prisma.image.deleteMany).not.toHaveBeenCalled();
  });
  it('rejects a concurrent replacement and cleans up the losing upload', async () => {
    const { avatars, tx, bucket } = setup();
    tx.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      avatars.upload(actor, {
        buffer: png,
        size: png.length,
        mimetype: 'image/png',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(bucket.remove).toHaveBeenCalledWith([
      bucket.upload.mock.calls[0][0],
    ]);
  });
  it('unlinks only the current account and does not delete an object belonging to another account', async () => {
    const { avatars, owner, tx, prisma, bucket } = setup();
    owner.imageId = 9;
    owner.imageUrl = {
      id: 9,
      url: `supabase://${AVATAR_BUCKET}/4/99/00000000-0000-0000-0000-000000000009.webp`,
    } as any;
    const result = await avatars.remove(actor);
    expect(tx.user.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 7, businessId: 3, isDeleted: false, imageId: 9 },
      data: { imageId: null },
    });
    expect(result.avatarUrl).toBeNull();
    expect(prisma.image.deleteMany).not.toHaveBeenCalled();
    expect(bucket.remove).not.toHaveBeenCalled();
  });
  it('does not fail profile reads when signing is unavailable', async () => {
    const { avatars, bucket } = setup();
    bucket.createSignedUrl.mockResolvedValue({
      error: { message: 'offline' },
      data: null,
    });
    expect(
      await avatars.urlFor(
        `supabase://${AVATAR_BUCKET}/3/7/00000000-0000-0000-0000-000000000009.webp`,
        7,
        3,
      ),
    ).toBeNull();
  });
});
describe('self-service contact fields', () => {
  it.each([
    'email',
    'isAdmin',
    'isSuperAdmin',
    'type',
    'businessId',
    'id',
    'imageId',
    'avatarUrl',
    'customerProfileId',
  ])('rejects privileged or unsupported field %s', async (field) => {
    const service = new UsersService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    await expect(
      service.updateSelf(actor, { [field]: 'injected' }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('clears an optional contact phone without changing login or customer links', async () => {
    const tx = {
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: 7 }),
        update: jest
          .fn()
          .mockResolvedValue({ id: 7, businessId: 3, imageUrl: null }),
      },
    };
    const service = new UsersService(
      { $transaction: (fn) => fn(tx) } as any,
      { log: jest.fn() } as any,
      {} as any,
      {} as any,
      { enqueueStaffEmail: jest.fn() } as any,
    );
    await service.updateSelf(actor, {
      firstName: ' Olena ',
      phoneNumber: null,
    });
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 7 },
        data: { firstName: 'Olena', phoneNumber: { disconnect: true } },
      }),
    );
  });
});
