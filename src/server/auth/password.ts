import 'server-only';

import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

// ~64 MB of memory per hash: costly enough to make offline cracking painful,
// cheap enough for a serverless request budget.
const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const KEY_LENGTH = 64;

/**
 * Stored as `scrypt:N:r:p$salt$hex`, the Werkzeug layout, which is the scrypt
 * variant Clerk can import. It uses the salt as text, so the salt has to be
 * readable characters. The strength is the same as the older `scrypt$…` layout.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, PARAMS);
  return `scrypt:${PARAMS.N}:${PARAMS.r}:${PARAMS.p}$${salt}$${derived.toString('hex')}`;
}

type StoredHash = { N: number; r: number; p: number; salt: string | Buffer; hash: Buffer };

function parseHash(stored: string): StoredHash | null {
  const current = /^scrypt:(\d+):(\d+):(\d+)\$([^$]+)\$([0-9a-f]+)$/.exec(stored);
  if (current) {
    const [, N, r, p, salt, hash] = current;
    return { N: Number(N), r: Number(r), p: Number(p), salt: salt!, hash: Buffer.from(hash!, 'hex') };
  }
  const [scheme, N, r, p, salt, hash, ...rest] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash || rest.length) return null;
  return {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    salt: Buffer.from(salt, 'base64'),
    hash: Buffer.from(hash, 'base64'),
  };
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed?.hash.length) return false;
  try {
    const derived = await scrypt(password.normalize('NFKC'), parsed.salt, parsed.hash.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: PARAMS.maxmem,
    });
    return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}

/** True for the older layout, which is replaced the next time its owner signs in. */
export function hasOldPasswordFormat(stored: string): boolean {
  return stored.startsWith('scrypt$');
}

/**
 * Burns a comparable amount of CPU when no user exists, so signup enumeration
 * cannot be done by timing the login endpoint.
 */
export async function fakeVerify(): Promise<void> {
  await scrypt('nitrate-timing-equaliser', randomBytes(16), KEY_LENGTH, PARAMS);
}
