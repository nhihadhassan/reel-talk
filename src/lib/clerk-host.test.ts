import { describe, expect, it } from 'vitest';

import { clerkHost, clerkPublicKey } from './clerk-host';
import { contentSecurityPolicy } from './content-security-policy';

const key = `pk_live_${btoa('clerk.example.test$')}`;

describe('Clerk switch', () => {
  it('reads the host out of a publishable key and refuses anything else', () => {
    expect(clerkHost(key)).toBe('clerk.example.test');
    for (const bad of ['', 'pk_live_', `sk_live_${btoa('clerk.example.test$')}`, `pk_live_${btoa("x.test; script-src *$")}`, `pk_live_${btoa('x.test')}`]) {
      expect(clerkHost(bad)).toBeNull();
    }
  });

  it('is on only with the switch and both keys', () => {
    const all = { CLERK_SIGN_IN: 'true', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: key, CLERK_SECRET_KEY: 'secret' };
    expect(clerkPublicKey(all)).toBe(key);
    for (const name of Object.keys(all)) expect(clerkPublicKey({ ...all, [name]: '' })).toBeNull();
    expect(clerkPublicKey({ ...all, CLERK_SIGN_IN: 'false' })).toBeNull();
  });

  it('knows the live site key, but only there and only when switched on', () => {
    const live = { CLERK_SIGN_IN: 'true', CLERK_SECRET_KEY: 'secret', VERCEL_ENV: 'production' };
    expect(clerkHost(clerkPublicKey(live)!)).toBe('clerk.reeltalk.nhihadhassan.ca');
    expect(clerkPublicKey({ ...live, VERCEL_ENV: 'preview' })).toBeNull();
    expect(clerkPublicKey({ ...live, CLERK_SIGN_IN: undefined })).toBeNull();
    expect(clerkPublicKey({ ...live, CLERK_SECRET_KEY: undefined })).toBeNull();
  });

  it('opens the page rules to Clerk only when it is on', () => {
    expect(contentSecurityPolicy(false)).not.toMatch(/clerk|cloudflare|undefined|null/);
    expect(contentSecurityPolicy(false)).toContain("frame-src 'none'");
    const on = contentSecurityPolicy(false, 'clerk.example.test');
    expect(on).toContain("script-src 'self' 'unsafe-inline' https://clerk.example.test");
    expect(on).not.toContain('unsafe-eval');
    expect(on).toContain("frame-ancestors 'none'");
  });
});
