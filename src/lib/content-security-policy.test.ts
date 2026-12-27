import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';
import { contentSecurityPolicy } from './content-security-policy';

describe('content security policy', () => {
  it('is sent on every page', async () => {
    const [everywhere] = await nextConfig.headers!();
    expect(everywhere!.source).toBe('/:path*');
    expect(everywhere!.headers).toContainEqual({
      key: 'Content-Security-Policy',
      value: contentSecurityPolicy(false),
    });
  });

  it('lets only TMDB artwork in from other sites', () => {
    const policy = contentSecurityPolicy(false);
    expect(policy.match(/https?:\/\/[^\s;]+/g)).toEqual(['https://image.tmdb.org']);
    expect(policy).not.toContain('unsafe-eval');
    for (const rule of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) {
      expect(policy).toContain(rule);
    }
  });
});
