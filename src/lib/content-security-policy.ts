/**
 * What a page may load and where it may send things. Fixed rather than built
 * per request, which would need middleware on every visit. Inline scripts stay
 * allowed because Next.js writes them; scripts from other sites do not.
 */
export function contentSecurityPolicy(
  development: boolean,
  /** Clerk's address for this site, when Clerk sign-in is on. */
  clerk: string | null = null,
): string {
  const devOnly = (value: string) => (development ? ` ${value}` : '');
  const forClerk = (value: string) => (clerk ? ` ${value}` : '');
  const protect = 'https://*.protect.clerk.com';
  const challenge = 'https://challenges.cloudflare.com';
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${devOnly("'unsafe-eval'")}${forClerk(`https://${clerk} ${challenge} ${protect}`)}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://image.tmdb.org${forClerk('https://img.clerk.com')}`,
    "font-src 'self'",
    `connect-src 'self'${devOnly('ws:')}${forClerk(`https://${clerk} ${protect}:*`)}`,
    `worker-src 'self'${forClerk('blob:')}`,
    "manifest-src 'self'",
    `frame-src ${clerk ? `${challenge} ${protect}` : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
