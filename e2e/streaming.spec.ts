import type { Page } from '@playwright/test';

import { expect, newMember, signUp, test } from './people';

async function addServices(page: Page, services: string[]) {
  await page.goto('/settings/streaming');
  await page.getByLabel('Country').selectOption('CA');
  await page.waitForURL(/country=CA/);
  // The plan with ads is part of the same service, so it is not offered twice.
  await expect(page.getByRole('checkbox')).toHaveCount(2);
  for (const name of services) await page.getByRole('checkbox', { name }).check();
  await page.getByRole('button', { name: 'Save services' }).click();
  await expect(page.getByText('Streaming services saved')).toBeVisible();
  await page.goto('/settings/streaming');
  await expect(page.getByLabel('Country')).toHaveValue('CA');
  for (const name of services) await expect(page.getByRole('checkbox', { name })).toBeChecked();
}

async function saveIdea(page: Page, club: string, film: string) {
  await page.goto(`${club}/queue`);
  await page.getByRole('button', { name: 'Add movie' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('searchbox').fill(film);
  await sheet.getByRole('option', { name: film }).click();
  await sheet.getByRole('button', { name: /save/i }).last().click();
  await expect(page.locator('#saved-by-your-club').getByRole('link', { name: film, exact: true })).toBeVisible();
}

test('a club sees which films its members can stream', async ({ newVisitor }) => {
  test.setTimeout(180_000);
  const [owner, phone] = [await newVisitor(), await newVisitor({ phone: true })];
  await newMember(owner, 'Ivy');
  await owner.goto('/clubs/new');
  await owner.getByLabel('Club name').fill('Streaming Society');
  await owner.getByRole('button', { name: 'Create club' }).click();
  await owner.waitForURL(/\/club\/[^/]+\?welcome=1/);
  const club = new URL(owner.url()).pathname;
  const invite = await owner.getByText(/\/join\/\w+$/).first().innerText();
  await phone.goto(invite);
  await phone.getByRole('link', { name: 'Create an account and join' }).click();
  await phone.waitForURL(/\/signup/);
  await signUp(phone, 'Joe');
  await phone.getByRole('button', { name: 'Skip setup' }).click();
  await phone.waitForURL(`**${club}?welcome=joined`);

  for (const film of ['The Lantern Harbour', 'Paper Weather', 'Nine Quiet Rooms']) await saveIdea(owner, club, film);
  await expect(owner.getByRole('link', { name: /Add your streaming services/ })).toBeVisible();

  await addServices(owner, ['Lumen Plus', 'Harbour TV']);
  await addServices(phone, ['Lumen Plus']);

  await owner.goto(`${club}/queue`);
  const saved = owner.locator('#saved-by-your-club').getByRole('listitem');
  await expect(saved.filter({ hasText: 'The Lantern Harbour' })).toContainText('Everyone can stream it');
  await expect(saved.filter({ hasText: 'Paper Weather' })).toContainText('1 of 2 can stream it');
  await expect(saved.filter({ hasText: 'Nine Quiet Rooms' })).toContainText('Not on your services');
  await expect(owner.getByText('2 of 2 members have added their services.')).toBeVisible();
  const filter = owner.getByRole('group', { name: 'Filter by streaming' });
  await filter.getByRole('button', { name: 'Someone can stream it' }).click();
  await expect(saved).toHaveCount(2);
  await filter.getByRole('button', { name: 'Everyone can stream it' }).click();
  await expect(saved).toHaveCount(1);
  await filter.getByRole('button', { name: 'Any film' }).click();
  await expect(saved).toHaveCount(3);

  await owner.goto(`${club}/round/new`);
  await owner.getByRole('button', { name: 'Customize round settings' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Start choosing' }).click();
  await owner.waitForURL(`**${club}`);
  await phone.goto(`${club}/pick`);
  const shelf = phone.getByRole('main');
  await shelf
    .getByRole('group', { name: 'Filter by streaming' })
    .getByRole('button', { name: 'Everyone can stream it' })
    .click();
  await expect(shelf.getByRole('button', { name: /The Lantern Harbour/ }).first()).toBeVisible();
  await expect(shelf.getByRole('button', { name: /Paper Weather/ })).toHaveCount(0);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
