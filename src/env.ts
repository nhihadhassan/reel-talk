import 'server-only';

import { BRAND } from '@/lib/brand';
import { clerkPublicKey } from '@/lib/clerk-host';

/**
 * Environment access. Values are read lazily so that a production build never
 * fails just because a runtime-only secret is absent from the build container.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. See .env.example for the full list.`,
    );
  }
  return value;
}

const DEFAULT_SIGNUP_LIMIT = 10;

export const env = {
  get databaseUrl() {
    return required('DATABASE_URL');
  },
  get directDatabaseUrl() {
    return process.env.DIRECT_DATABASE_URL || required('DATABASE_URL');
  },
  get sessionSecret() {
    return required('SESSION_SECRET');
  },
  get tmdbApiKey() {
    return process.env.TMDB_API_KEY?.trim() || null;
  },
  get resendApiKey() {
    return process.env.RESEND_API_KEY?.trim() || null;
  },
  get emailFrom() {
    // Reads the brand rather than repeating it, so a rename cannot leave a
    // stale name on the one string recipients see before they open anything.
    return process.env.EMAIL_FROM?.trim() || `${BRAND.short} <onboarding@resend.dev>`;
  },
  /** `SIGNUPS_CLOSED=true` stops new accounts. Existing members are unaffected. */
  get signUpsClosed() {
    return process.env.SIGNUPS_CLOSED?.trim().toLowerCase() === 'true';
  },
  /** How many new accounts may be created, on top of the members from before the limit. */
  get signUpLimit() {
    const limit = Number(process.env.SIGNUP_LIMIT?.trim() || DEFAULT_SIGNUP_LIMIT);
    return Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_SIGNUP_LIMIT;
  },
  /**
   * Clerk sign-in, or null while `CLERK_SIGN_IN` is not `true` or a key is
   * missing. Then members sign in with their Reel Talk password as before.
   */
  get clerk(): { publishableKey: string; secretKey: string; origins: string[] } | null {
    const publishableKey = clerkPublicKey(process.env);
    if (!publishableKey) return null;
    const preview = process.env.VERCEL_ENV === 'preview';
    const hosts = preview ? [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL] : [];
    return {
      publishableKey,
      secretKey: required('CLERK_SECRET_KEY').trim(),
      origins: [
        new URL(env.siteUrl).origin,
        ...hosts.filter((host) => host !== undefined).map((host) => `https://${host}`),
      ],
    };
  },
  get cronSecret() {
    return process.env.CRON_SECRET?.trim() || null;
  },
  get movieProvider() {
    const explicit = process.env.MOVIE_PROVIDER?.trim();
    if (explicit === 'offline' || explicit === 'tmdb') return explicit;
    return process.env.TMDB_API_KEY?.trim() ? 'tmdb' : 'offline';
  },
  get siteUrl() {
    return (
      process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : 'http://localhost:3000')
    );
  },
  get isProduction() {
    return process.env.NODE_ENV === 'production';
  },
};

/** True when the app has everything it needs to talk to a database. */
export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.SESSION_SECRET);
}
