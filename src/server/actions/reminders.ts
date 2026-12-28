'use server';

import { z } from 'zod';

import { getCurrentSessionId, requireUser } from '@/server/auth/session';
import { actionGuard, type ActionResult } from '@/server/errors';
import { consumeRateLimit } from '@/server/rate-limit';
import { removeDevice, saveDevice, sendTestPush } from '@/server/services/push';

const endpoint = z.string().max(1024);
const deviceSchema = z.object({ endpoint, p256dh: z.string().max(200), auth: z.string().max(100) });

export async function saveDeviceAction(input: z.infer<typeof deviceSchema>): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await consumeRateLimit('push_device', user.id);
    await saveDevice(user.id, await getCurrentSessionId(), deviceSchema.parse(input));
    return null;
  });
}

export async function removeDeviceAction(address: string): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await removeDevice(user.id, endpoint.parse(address));
    return null;
  });
}

export async function sendTestReminderAction(address: string): Promise<ActionResult<{ sent: boolean }>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await consumeRateLimit('push_test', user.id);
    return { sent: await sendTestPush(user.id, endpoint.parse(address)) };
  });
}
