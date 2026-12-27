import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { visitorKey } from './request-ip';

const key = (headers: Record<string, string>) => visitorKey(new Headers(headers));

describe('visitorKey', () => {
  it('separates visitors', () => {
    expect(key({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })).toBe('203.0.113.7');
    expect(key({ 'x-real-ip': '203.0.113.8' })).toBe('203.0.113.8');
    expect(key({})).toBe('unknown');
  });

  it('counts one IPv6 network as one visitor', () => {
    const first = key({ 'x-forwarded-for': '2001:db8:0:1::5' });
    expect(first).toBe('2001:db8:0:1::/64');
    expect(key({ 'x-forwarded-for': '2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd' })).toBe(first);
    expect(key({ 'x-forwarded-for': '2001:db8:0:2::5' })).not.toBe(first);
    expect(key({ 'x-forwarded-for': '::ffff:203.0.113.7' })).toBe('203.0.113.7');
  });
});
