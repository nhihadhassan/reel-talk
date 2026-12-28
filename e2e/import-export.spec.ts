import { execFileSync } from 'node:child_process';

import type { Page } from '@playwright/test';

import { expect, signUp, test } from './people';

const csv = (name: string, lines: string[]) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(lines.join('\n')),
});

const HISTORY = [
  csv('diary.csv', [
    'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date',
    '2024-03-02,The Lantern Harbour,1994,https://boxd.it/a1,4.5,,,2024-03-01',
    '2024-06-10,The Lantern Harbour,1994,https://boxd.it/a2,5,Yes,,2024-06-09',
    '2024-07-02,Twice Tomorrow,,https://boxd.it/a3,3,,,2024-07-01',
    '2024-08-02,A Film Nobody Has Heard Of,1931,https://boxd.it/a4,2,,,2024-08-01',
  ]),
  csv('watchlist.csv', ['Date,Name,Year,Letterboxd URI', '2024-01-01,Copper Orchard,1987,https://boxd.it/b1']),
];

async function importHistory(page: Page) {
  // The file box only listens once the page has finished starting up.
  await page.waitForLoadState('networkidle');
  await page.locator('input[type=file]').setInputFiles(HISTORY);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
}

async function finishImport(page: Page) {
  await page.getByRole('button', { name: 'Import my history' }).click();
  await expect(page.getByRole('heading', { name: 'Import complete' })).toBeVisible();
}

test('a member brings their history in and takes it out again', async ({ newVisitor }) => {
  const page = await newVisitor();
  await page.goto('/signup');
  const member = await signUp(page, 'Dee');
  await page.getByRole('main').getByRole('link', { name: 'Import from Letterboxd' }).click();
  await page.waitForURL(/\/import\?/);

  await importHistory(page);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await expect(page.getByText('A Film Nobody Has Heard Of').first()).toBeVisible();
  await page.getByRole('button', { name: /^Only me/ }).click();
  await finishImport(page);
  await page.getByRole('link', { name: 'Continue setup' }).click();
  await expect(page.getByRole('heading', { name: 'Make it yours' })).toBeVisible();

  const archive = async () => {
    const response = await page.request.get('/api/account/export');
    expect(response.status()).toBe(200);
    const path = test.info().outputPath(`export-${Date.now()}.zip`);
    await (await import('node:fs/promises')).writeFile(path, await response.body());
    const read = (name: string) => execFileSync('unzip', ['-p', path, name], { encoding: 'utf8' });
    return { diary: read('letterboxd/diary.csv'), watchlist: read('letterboxd/watchlist.csv'), all: read('nitrate.json') };
  };

  const first = await archive();
  const viewings = first.diary.split('\n').filter((line) => line.includes('The Lantern Harbour'));
  expect(viewings).toHaveLength(2);
  expect(first.diary).toMatch(/The Lantern Harbour.*4\.5.*2024-03-01/);
  expect(first.diary).toMatch(/The Lantern Harbour.*5.*2024-06-09/);
  expect(first.diary).not.toContain('Nobody Has Heard Of');
  expect(first.watchlist).toContain('Copper Orchard');
  expect(first.all).not.toMatch(/passwordHash|scrypt/i);

  // The same files again, left on "Anyone", add nothing and publish nothing.
  await page.goto('/import');
  await importHistory(page);
  await finishImport(page);
  const second = await archive();
  expect(second.diary).toBe(first.diary);
  expect(second.watchlist).toBe(first.watchlist);

  // Nobody else sees the entries, and only the owner can export.
  const stranger = await newVisitor();
  await stranger.goto(`/@${member.username}/diary`);
  await expect(stranger.getByText('The Lantern Harbour')).toHaveCount(0);
  expect((await stranger.request.get('/api/account/export')).status()).toBe(401);
});
