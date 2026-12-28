/** A publishable key is `pk_<env>_` and then the Clerk host, base64 encoded with a `$` at the end. */
export function clerkHost(publishableKey: string): string | null {
  const encoded = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(publishableKey)?.[1];
  if (!encoded) return null;
  const host = /^([a-z0-9.-]+)\$$/.exec(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')))?.[1];
  return host ?? null;
}

/** Reel Talk's live key. Public by design: every sign-in page contains it. Used on the live site only. */
const LIVE_KEY = 'pk_live_Y2xlcmsucmVlbHRhbGsubmhpaGFkaGFzc2FuLmNhJA==';

/** Clerk's public key when Clerk sign-in is switched on, else null and the site uses its own passwords. */
export function clerkPublicKey(vars: Record<string, string | undefined>): string | null {
  const live = vars.VERCEL_ENV === 'production' ? LIVE_KEY : undefined;
  const key = vars.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() || live;
  const on = vars.CLERK_SIGN_IN?.trim().toLowerCase() === 'true';
  return on && key && vars.CLERK_SECRET_KEY?.trim() && clerkHost(key) ? key : null;
}
