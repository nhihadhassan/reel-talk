import { readFileSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';

import { test as base, expect, type Browser, type Page } from '@playwright/test';

import { SERVER_LOG } from './environment';

export { expect };

export const PASSWORD = 'browser-test-pass-1';
export type Person = { page: Page; name: string; username: string; email: string };

type Fixtures = { newVisitor: (options?: { phone?: boolean }) => Promise<Page> };

/**
 * Every visitor gets their own browser session and address, so sign-up limits
 * apply per person as they do for real. Any page error fails the test.
 */
export const test = base.extend<Fixtures>({
  newVisitor: async ({ browser }: { browser: Browser }, provide) => {
    const problems: string[] = [];
    const contexts: Awaited<ReturnType<Browser['newContext']>>[] = [];
    await provide(async ({ phone = false } = {}) => {
      const context = await browser.newContext({
        viewport: phone ? { width: 375, height: 812 } : { width: 1360, height: 900 },
        hasTouch: phone,
        extraHTTPHeaders: { 'x-forwarded-for': `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` },
      });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (error) => problems.push(`${page.url()} ${error.message}`));
      page.on('console', (message) => {
        if (/Content Security Policy/.test(message.text())) problems.push(message.text());
      });
      return page;
    });
    await Promise.all(contexts.map((context) => context.close()));
    expect(problems, 'errors on the pages visited').toEqual([]);
  },
});

/** Fills in the sign-up form. The visitor must already be on it. */
export async function signUp(page: Page, name: string): Promise<Person> {
  const username = `${name.toLowerCase()}_${randomUUID().slice(0, 8)}`;
  const email = `${username}@example.test`;
  await page.getByLabel('Display name').fill(name);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('form button[type=submit]').click();
  await page.waitForURL(/\/onboarding/);
  return { page, name, username, email };
}

export async function newMember(page: Page, name: string): Promise<Person> {
  await page.goto('/signup');
  const person = await signUp(page, name);
  await page.getByRole('button', { name: 'Skip setup' }).click();
  await page.waitForURL(`**/@${person.username}`);
  return person;
}

export async function signIn(page: Page, identifier: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email or username').fill(identifier);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
}

/** The newest link of this kind emailed to an address. Test email goes to the server log. */
export async function emailedLink(email: string, path: '/confirm-email' | '/reset-password'): Promise<string> {
  let link: string | undefined;
  await expect(() => {
    const messages = readFileSync(SERVER_LOG, 'utf8').split('[email:console] ');
    link = messages
      .filter((message) => message.startsWith(`to=${email} `))
      .map((message) => new RegExp(`${path}#token=[\\w.-]+`).exec(message)?.[0])
      .filter(Boolean)
      .at(-1);
    expect(link, `an email with a ${path} link`).toBeTruthy();
  }).toPass({ timeout: 10_000 });
  return link!;
}
