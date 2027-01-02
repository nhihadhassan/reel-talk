import 'server-only';

import { and, eq, inArray, lt, notExists, sql, type SQL } from 'drizzle-orm';

import { db, type Tx } from '@/server/db';
import { referencesTo } from '@/server/db/references';
import { clubDiscussionPosts, mediaAssets, reports } from '@/server/db/schema';

/** Long enough to upload a picture and come back later to save the form. */
const KEEP_DAYS = 7;
const MAX_PER_RUN = 200;

/**
 * Nothing shows this picture: no profile, no club, no discussion post and no
 * report. Posts and reports hold the id inside their text, where no foreign key
 * protects it. Deleted posts keep their text, so they keep their picture too.
 */
function unusedPicture(tx: Tx): SQL {
  const id = sql`${mediaAssets.id}::text`;
  return and(
    ...referencesTo(mediaAssets).map((column) =>
      notExists(tx.select({ one: sql`1` }).from(column.table).where(eq(column, mediaAssets.id))),
    ),
    notExists(
      tx.select({ one: sql`1` }).from(clubDiscussionPosts)
        .where(sql`strpos(lower(${clubDiscussionPosts.body}), ${id}) > 0`),
    ),
    notExists(
      tx.select({ one: sql`1` }).from(reports)
        .where(sql`strpos(lower(${reports.snapshot}::text), ${id}) > 0`),
    ),
  )!;
}

/**
 * Deletes pictures that were replaced, or uploaded and never used. Rows are
 * locked and then checked again, so one being put to use meanwhile stays.
 */
export async function prunePictures(): Promise<number> {
  const before = new Date(Date.now() - KEEP_DAYS * 86_400_000);
  return db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(lt(mediaAssets.createdAt, before), unusedPicture(tx)))
      .limit(MAX_PER_RUN)
      .for('update', { skipLocked: true });
    if (!locked.length) return 0;
    const removed = await tx
      .delete(mediaAssets)
      .where(and(inArray(mediaAssets.id, locked.map((row) => row.id)), unusedPicture(tx)))
      .returning({ id: mediaAssets.id });
    return removed.length;
  });
}
