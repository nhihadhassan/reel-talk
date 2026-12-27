/**
 * What a page may load and where it may send things. Fixed rather than built
 * per request, which would need middleware on every visit. Inline scripts stay
 * allowed because Next.js writes them; scripts from other sites do not.
 */
export function contentSecurityPolicy(development: boolean): string {
  const devOnly = (value: string) => (development ? ` ${value}` : '');
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${devOnly("'unsafe-eval'")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://image.tmdb.org",
    "font-src 'self'",
    `connect-src 'self'${devOnly('ws:')}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
