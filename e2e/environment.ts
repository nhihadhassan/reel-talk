export const SERVER_LOG = '.next/browser-tests-server.log';

/**
 * The browser tests create members and clubs, so they only ever run against a
 * database on this machine. Anything else is refused before connecting.
 */
export function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL?.trim();
  if (!value) throw new Error('Set TEST_DATABASE_URL to a throwaway database on this machine.');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)) {
    throw new Error('Browser tests refuse to run: TEST_DATABASE_URL is not on this machine.');
  }
  return value;
}
