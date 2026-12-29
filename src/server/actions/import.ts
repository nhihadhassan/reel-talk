'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { IMPORT_SOURCES, type ImportSource } from '@/lib/import/types';
import { track } from '@/server/analytics';
import { requireUser } from '@/server/auth/session';
import { actionGuard, type ActionResult } from '@/server/errors';
import {
  createImportBatch,
  matchBatch,
  runImport,
  setRowMatch,
  type ImportProgress,
} from '@/server/import/importer';
import { consumeRateLimit } from '@/server/rate-limit';

const text = (max: number) => z.string().max(max);

/** The browser reads the files, so this is the only place their contents are checked. */
const uploadSchema = z.object({
  source: z.enum(Object.keys(IMPORT_SOURCES) as [ImportSource, ...ImportSource[]]),
  fileNames: z.array(text(300)).max(500),
  rows: z
    .array(
      z.object({
        kind: z.enum(['diary', 'review', 'rating', 'watched', 'watchlist', 'list_item']),
        rawTitle: z.string().min(1).max(500),
        rawYear: z.number().int().min(0).max(9999).nullable(),
        rawUri: text(500).nullable(),
        key: z.string().min(1).max(2_000),
        payload: z.object({
          watchedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          rating: z.number().int().min(1).max(10).nullable().optional(),
          review: text(100_000).nullable().optional(),
          tags: z.array(text(200)).max(200).optional(),
          rewatch: z.boolean().optional(),
          liked: z.boolean().optional(),
          containsSpoilers: z.boolean().optional(),
          listName: text(300).optional(),
          position: z.number().int().nullable().optional(),
          note: text(5_000).nullable().optional(),
          imdbId: z.string().regex(/^tt\d{5,12}$/).optional(),
          tmdbId: z.string().regex(/^\d{1,9}$/).optional(),
          altTitle: text(500).optional(),
        }),
      }),
    )
    .min(1, 'We could not find any films in those files.')
    .max(10_000, 'That export is unusually large. Split it and try again.'),
});

export async function startImportAction(
  input: z.infer<typeof uploadSchema>,
): Promise<ActionResult<{ batchId: string; staged: number }>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await consumeRateLimit('import', user.id);
    const parsed = uploadSchema.parse(input);
    const { batch, staged } = await createImportBatch(user.id, parsed);
    await track('import_started', user.id, { batchId: batch.id, rows: staged, source: parsed.source });
    return { batchId: batch.id, staged };
  });
}

/**
 * Matching runs in slices driven by the client rather than one long request, so
 * a big export cannot exceed a serverless timeout and progress is visible.
 */
export async function matchImportSliceAction(
  batchId: string,
): Promise<ActionResult<{ remaining: number }>> {
  return actionGuard(async () => {
    const user = await requireUser();
    const result = await matchBatch(user.id, batchId, 24);
    return result;
  });
}

export async function resolveImportRowAction(
  rowId: string,
  providerId: string | null,
): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await setRowMatch(user.id, rowId, providerId);
    return null;
  });
}

const visibilitySchema = z.enum(['public', 'followers', 'private']);

export async function confirmImportAction(
  batchId: string,
  visibility: z.infer<typeof visibilitySchema>,
): Promise<ActionResult<ImportProgress>> {
  return actionGuard(async () => {
    const user = await requireUser();
    const progress = await runImport(user.id, batchId, {
      visibility: visibilitySchema.parse(visibility),
    });
    if (!progress.done) return progress;
    const summary = progress.summary;
    await track('import_completed', user.id, { batchId, ...summary });
    revalidatePath(`/@${user.username}`);
    revalidatePath('/');
    return progress;
  });
}
