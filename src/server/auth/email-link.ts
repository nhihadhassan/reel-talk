import 'server-only';

import { createEmailToken } from '@/server/auth/email-token';
import type { User } from '@/server/db/schema';
import { confirmEmailEmail } from '@/server/email/templates';
import { mailTransport } from '@/server/email/transport';
import { RateLimitError } from '@/server/errors';
import { consumeRateLimit } from '@/server/rate-limit';

export type EmailLinkResult = 'sent' | 'limited' | 'failed';

/** Emails a link proving `address` is readable by this member. Never throws. */
export async function sendEmailLink(user: User, address: string): Promise<EmailLinkResult> {
  try {
    await consumeRateLimit('email_link', user.id);
    await consumeRateLimit('email_link_total', 'all');
    const email = confirmEmailEmail({
      username: user.username,
      token: createEmailToken(user, address),
      isChange: address.toLowerCase() !== user.email.toLowerCase(),
    });
    const outcome = await mailTransport().send({ ...email, to: address });
    if (outcome.ok) return 'sent';
    console.error('[auth] confirmation email failed', outcome.error);
    return 'failed';
  } catch (error) {
    if (error instanceof RateLimitError) return 'limited';
    console.error('[auth] confirmation email failed', error);
    return 'failed';
  }
}
