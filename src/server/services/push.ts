import 'server-only';

import { createECDH, hkdfSync } from 'node:crypto';

import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { after } from 'next/server';
import { sendNotification, WebPushError } from 'web-push';

import { env } from '@/env';
import { isPushEndpoint, phoneReminder } from '@/lib/reminders';
import { db } from '@/server/db';
import { notifications, pushSubscriptions, users } from '@/server/db/schema';
import { ValidationError } from '@/server/errors';

const MAX_DEVICES = 10;
const BATCH = 200;
const AT_ONCE = 10;
const SEND_TIMEOUT_MS = 8_000;
/** Older than this and the moment has passed; it is still in the app. */
const STALE_MS = 6 * 60 * 60 * 1000;
/** How long the push service keeps trying a phone that is off. */
const KEEP_TRYING_SECONDS = 12 * 60 * 60;

export type Device = { endpoint: string; p256dh: string; auth: string };
export type PushMessage = { title: string; body: string; url: string; tag?: string };
export type Delivery = 'sent' | 'gone' | 'failed';
export type SendPush = (device: Device, message: PushMessage) => Promise<Delivery>;
export type PushResult = { sent: number; failed: number; removed: number };

let cachedKeys: { secret: string; publicKey: string; privateKey: string } | null = null;

/**
 * The key pair that proves to push services that a message is ours. Derived
 * from the session secret, so there is no extra secret to look after. If that
 * secret changes, devices notice the new public key and register again.
 */
function pushKeys(): { publicKey: string; privateKey: string } {
  const secret = env.sessionSecret;
  if (cachedKeys?.secret === secret) return cachedKeys;
  for (let attempt = 0; ; attempt += 1) {
    const privateKey = Buffer.from(hkdfSync('sha256', secret, 'reel-talk', `web-push-key:${attempt}`, 32));
    const pair = createECDH('prime256v1');
    try {
      pair.setPrivateKey(privateKey);
    } catch {
      continue; // About one in four billion values is not a valid key.
    }
    cachedKeys = {
      secret,
      publicKey: pair.getPublicKey().toString('base64url'),
      privateKey: privateKey.toString('base64url'),
    };
    return cachedKeys;
  }
}

export function pushPublicKey(): string {
  return pushKeys().publicKey;
}

/** Contents are encrypted for the device, so the push service cannot read them. */
export const sendPush: SendPush = async (device, message) => {
  if (!isPushEndpoint(device.endpoint)) return 'gone';
  try {
    await sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(message),
      {
        TTL: KEEP_TRYING_SECONDS,
        urgency: 'high',
        timeout: SEND_TIMEOUT_MS,
        vapidDetails: {
          // Apple refuses a local address here.
          subject: env.siteUrl.startsWith('https://') ? env.siteUrl : 'https://reeltalk.nhihadhassan.ca',
          ...pushKeys(),
        },
      },
    );
    return 'sent';
  } catch (error) {
    const status = error instanceof WebPushError ? error.statusCode : null;
    if (status === 404 || status === 410) return 'gone';
    // Never the address: whoever holds it could try to reach the device.
    console.error('[push] could not deliver', new URL(device.endpoint).hostname, status ?? 'no answer');
    return 'failed';
  }
};

function decodedLength(value: string): number {
  return /^[\w-]+={0,2}$/.test(value) ? Buffer.from(value, 'base64url').length : 0;
}

export async function saveDevice(userId: string, sessionId: string | null, device: Device): Promise<void> {
  if (
    !isPushEndpoint(device.endpoint) ||
    decodedLength(device.p256dh) !== 65 ||
    decodedLength(device.auth) !== 16
  ) {
    throw new ValidationError('This browser cannot receive reminders.');
  }
  const { endpoint, p256dh, auth } = device;
  await db
    .insert(pushSubscriptions)
    .values({ userId, sessionId, endpoint, p256dh, auth })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, sessionId, p256dh, auth, updatedAt: new Date() },
    });

  const extra = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.updatedAt))
    .offset(MAX_DEVICES);
  if (extra.length) {
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, extra.map((row) => row.id)));
  }
}

export async function removeDevice(userId: string, endpoint: string): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

export async function sendTestPush(userId: string, endpoint: string, send: SendPush = sendPush): Promise<boolean> {
  const [device] = await db
    .select()
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .limit(1);
  if (!device) return false;
  const delivery = await send(device, {
    title: 'Reminders are on',
    body: 'This is what a Reel Talk reminder looks like.',
    url: '/settings/notifications',
    tag: 'test',
  });
  if (delivery === 'gone') await removeDevice(userId, endpoint);
  return delivery === 'sent';
}

/**
 * Sends what `notify` queued. Each row is claimed before anything goes out, so
 * two runs at once cannot buzz a phone twice. That also means a failed send is
 * not repeated: the reminder is still in the app and in email.
 */
export async function flushPushQueue(send: SendPush = sendPush): Promise<PushResult> {
  const result: PushResult = { sent: 0, failed: 0, removed: 0 };
  const waiting = db
    .select({ id: notifications.id })
    .from(notifications)
    .where(isNotNull(notifications.pushQueuedAt))
    .orderBy(notifications.pushQueuedAt)
    .limit(BATCH)
    .for('update', { skipLocked: true });
  const claimed = await db
    .update(notifications)
    .set({ pushQueuedAt: null })
    .where(and(inArray(notifications.id, waiting), isNotNull(notifications.pushQueuedAt)))
    .returning();

  const due = claimed.filter(
    (row) => !row.readAt && row.createdAt.getTime() > Date.now() - STALE_MS && phoneReminder(row.type),
  );
  if (!due.length) return result;

  const devices = await db
    .select({
      device: pushSubscriptions,
      movieNights: users.pushMovieNights,
      picksAndVoting: users.pushPicksAndVoting,
      winnerSelected: users.pushWinnerSelected,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(
      and(
        inArray(pushSubscriptions.userId, [...new Set(due.map((row) => row.userId))]),
        isNull(users.deletedAt),
        isNull(users.suspendedAt),
      ),
    );

  const jobs = due.flatMap((row) => {
    const { kind, title } = phoneReminder(row.type)!;
    return devices
      .filter((entry) => entry.device.userId === row.userId && entry[kind])
      .map(({ device }) => ({
        device,
        message: {
          title,
          body: row.body ?? '',
          url: row.url,
          // A newer message about the same thing replaces the older one.
          tag: `${row.type}:${row.clubId ?? row.id}`,
        },
      }));
  });

  const gone: string[] = [];
  for (let start = 0; start < jobs.length; start += AT_ONCE) {
    await Promise.all(
      jobs.slice(start, start + AT_ONCE).map(async ({ device, message }) => {
        const delivery = await send(device, message);
        if (delivery === 'gone') gone.push(device.id);
        else result[delivery] += 1;
      }),
    );
  }
  if (gone.length) {
    const removed = await db
      .delete(pushSubscriptions)
      .where(inArray(pushSubscriptions.id, gone))
      .returning({ id: pushSubscriptions.id });
    result.removed = removed.length;
  }
  return result;
}

/** Sends once the page has answered, and after the change that caused it is saved. */
export function sendPushSoon(): void {
  try {
    after(() => flushPushQueue().catch((error) => console.error('[push] sending failed', error)));
  } catch {
    // Not inside a request. The next daily job sends it.
  }
}

/** Devices whose owner has not come back for a long time. */
export async function pruneDevices(): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(and(isNull(pushSubscriptions.sessionId), sql`${pushSubscriptions.updatedAt} < now() - interval '90 days'`));
}
