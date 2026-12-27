'use server';

import { createHash } from 'node:crypto';

import { z } from 'zod';

import { requireUser } from '@/server/auth/session';
import { db } from '@/server/db';
import { mediaAssets } from '@/server/db/schema';
import { actionGuard, ValidationError, type ActionResult } from '@/server/errors';
import { checkImage } from '@/server/image-check';
import { consumeRateLimit } from '@/server/rate-limit';

const MAX_BYTES = 2 * 1024 * 1024;

const schema = z.object({
  kind: z.enum(['avatar', 'club_image', 'list_cover']),
  dataUrl: z.string().max(4_000_000),
});

/**
 * Accepts a client-downscaled data URL and stores the bytes.
 *
 * Nothing the client claims is trusted: the type and dimensions come from the
 * bytes themselves, and the decoded size is capped.
 */
export async function uploadImageAction(
  input: z.infer<typeof schema>,
): Promise<ActionResult<{ assetId: string }>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await consumeRateLimit('upload', user.id);
    const parsed = schema.parse(input);

    const match = /^data:[a-z/+-]+;base64,(.+)$/i.exec(parsed.dataUrl);
    if (!match) throw new ValidationError('That image could not be read.');

    const data = Buffer.from(match[1]!, 'base64');
    if (data.byteLength === 0) throw new ValidationError('That image is empty.');
    if (data.byteLength > MAX_BYTES) throw new ValidationError('That image is too large.');

    const image = checkImage(data);
    if (!image) throw new ValidationError('Use a JPEG, PNG, WebP or GIF image.');
    const checksum = createHash('sha256').update(data).digest('hex').slice(0, 32);

    const [asset] = await db
      .insert(mediaAssets)
      .values({
        ownerUserId: user.id,
        kind: parsed.kind,
        mime: image.mime,
        width: image.width,
        height: image.height,
        byteSize: data.byteLength,
        checksum,
        data,
      })
      .returning({ id: mediaAssets.id });

    return { assetId: asset.id };
  });
}
