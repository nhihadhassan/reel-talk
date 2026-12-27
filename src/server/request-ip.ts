import 'server-only';

type HeaderReader = Pick<Headers, 'get'>;

/**
 * Who a signed-out request counts against for rate limits. Vercel overwrites
 * `x-forwarded-for`, so a visitor cannot choose this value.
 */
export function visitorKey(headerList: HeaderReader): string {
  const ip =
    headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    headerList.get('x-real-ip')?.trim() ||
    'unknown';
  return ip.includes(':') ? ipv6Network(ip) : ip;
}

/** One home or phone gets a whole /64, so counting full addresses limits nobody. */
function ipv6Network(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - start.length - end.length);
  const groups = [...start, ...Array<string>(gap).fill('0'), ...end];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
