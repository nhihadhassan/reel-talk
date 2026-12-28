'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { requireUser } from '@/server/auth/session';
import { actionGuard, type ActionResult } from '@/server/errors';
import { saveStreamingServices } from '@/server/services/streaming';

const schema = z.object({
  region: z.string().trim().regex(/^[A-Za-z]{2}$/, 'Choose a country from the list.'),
  services: z.array(z.string().max(120)).max(300),
});

export async function saveStreamingServicesAction(input: z.infer<typeof schema>): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await saveStreamingServices(user.id, schema.parse(input));
    revalidatePath('/settings/streaming');
    return null;
  });
}
