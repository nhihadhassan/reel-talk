import 'server-only';

import { z } from 'zod';

import { safeUsername } from '@/lib/community-safety';

const RESERVED_USERNAMES = new Set([
  'admin',
  'about',
  'api',
  'clubs',
  'club',
  'explore',
  'film',
  'films',
  'help',
  'home',
  'list',
  'lists',
  'login',
  'logout',
  'me',
  'media',
  'nitrate',
  'notifications',
  'person',
  'privacy',
  'review',
  'search',
  'settings',
  'signup',
  'support',
  'terms',
  'guidelines',
  'watchlist',
  'onboarding',
  'moderation',
  'staff',
]);

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'At least 3 characters.')
  .max(20, 'At most 20 characters.')
  .regex(/^[a-zA-Z0-9_]+$/, 'Letters, numbers and underscores only.')
  .refine((value) => !RESERVED_USERNAMES.has(value.toLowerCase()) && safeUsername(value), 'That username is reserved.');

export const displayNameSchema = z.string().trim().min(1, 'Tell us what to call you.').max(50);

export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters.')
  .max(200, 'That is longer than we can store.');

export function fieldErrors(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && !fields[key]) fields[key] = issue.message;
  }
  return fields;
}
