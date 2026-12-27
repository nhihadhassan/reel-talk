import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '@/env';

/**
 * Links that prove somebody can read mail sent to an address. Signed rather
 * than stored, like password reset links. The signature covers the account's
 * current email and password, so a link stops working once either changes.
 */
export const EMAIL_LINK_TTL_MS = 24 * 60 * 60 * 1000;

export type EmailSubject = { id: string; email: string; passwordHash: string };

function sign(subject: EmailSubject, address: string, expiresAt: number): Buffer {
  return createHmac('sha256', env.sessionSecret)
    .update(
      JSON.stringify([
        'email-link',
        subject.id,
        expiresAt,
        address,
        subject.email.toLowerCase(),
        subject.passwordHash,
      ]),
    )
    .digest();
}

export function createEmailToken(subject: EmailSubject, address: string, now = Date.now()): string {
  const expiresAt = now + EMAIL_LINK_TTL_MS;
  const signature = sign(subject, address, expiresAt).toString('base64url');
  return `${expiresAt}.${Buffer.from(address).toString('base64url')}.${signature}`;
}

/** The address the link proves, or null if it is not valid for this account. */
export function readEmailToken(token: string, subject: EmailSubject, now = Date.now()): string | null {
  const match = /^(\d{13})\.([\w-]{1,400})\.([\w-]{43})$/.exec(token);
  if (!match) return null;
  const expiresAt = Number(match[1]);
  if (expiresAt <= now) return null;
  const address = Buffer.from(match[2]!, 'base64url').toString('utf8');
  const given = Buffer.from(match[3]!, 'base64url');
  const expected = sign(subject, address, expiresAt);
  return given.length === expected.length && timingSafeEqual(given, expected) ? address : null;
}
