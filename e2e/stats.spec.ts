import { expect, newMember, test } from './people';

const csv = (name: string, lines: string[]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) });

test('statistics cover an imported history and keep private viewings private', async ({ newVisitor }) => {
  const page = await newVisitor();
  const member = await newMember(page, 'Fay');
  await page.goto('/import');
  await page.waitForLoadState('networkidle');
  await page.locator('input[type=file]').setInputFiles([
    csv('diary.csv', [
      'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date',
      '2024-03-02,The Lantern Harbour,1994,https://boxd.it/a1,4.5,,,2024-03-01',
      '2024-06-10,The Lantern Harbour,1994,https://boxd.it/a2,5,Yes,,2024-06-09',
      '2023-07-02,Copper Orchard,1987,https://boxd.it/a3,3,,,2023-07-01',
    ]),
    csv('ratings.csv', ['Date,Name,Year,Letterboxd URI,Rating', '2022-01-01,Paper Weather,2003,https://boxd.it/a5,4']),
  ]);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
  await page.getByRole('button', { name: /^Only me/ }).click();
  await page.getByRole('button', { name: 'Import my history' }).click();
  await expect(page.getByRole('heading', { name: 'Import complete' })).toBeVisible();

  // Nothing is dated this year, so the page opens on everything.
  await page.goto(`/@${member.username}/stats`);
  const main = page.getByRole('main');
  const figure = (label: string) => main.locator('dl > div').filter({ hasText: new RegExp(`^${label}`) }).getByRole('definition');
  await expect(main.getByRole('heading', { name: 'All time' })).toBeVisible();
  await expect(figure('Films')).toHaveText('3');
  await expect(figure('Viewings')).toHaveText('3');
  await expect(main.getByText('plus 1 film without a date')).toBeVisible();
  await expect(main.getByText('3 films are missing genres, length or cast')).toBeVisible();
  await expect(main.getByRole('row', { name: /1990s/ })).toContainText('5.0★');

  await main.getByRole('link', { name: '2024: 2 viewings' }).click();
  await expect(main.getByRole('heading', { name: '2024', exact: true })).toBeVisible();
  await expect(figure('Rewatches')).toHaveText('1');
  await main.getByRole('link', { name: 'June: 1 viewing' }).click();
  await expect(main.getByRole('heading', { name: 'June 2024' })).toBeVisible();
  await expect(figure('Viewings')).toHaveText('1');

  // The rating without a date shows on the profile anyway; the diary was kept private.
  const visitor = await newVisitor({ phone: true });
  await visitor.goto(`/@${member.username}/stats?scope=all`);
  const seen = visitor.getByRole('main');
  await expect(seen.locator('dl > div').filter({ hasText: /^Films/ }).getByRole('definition')).toHaveText('1');
  await expect(seen.getByText('The Lantern Harbour')).toHaveCount(0);
  await expect(seen.getByText(/missing genres/)).toHaveCount(0);
  for (const path of ['', '/films', '/films?sort=rating']) {
    await visitor.goto(`/@${member.username}${path}`);
    await expect(seen.getByRole('link', { name: /Paper Weather/ }).first()).toBeVisible();
    await expect(seen.getByRole('link', { name: /The Lantern Harbour|Copper Orchard/ })).toHaveCount(0);
  }
  await page.goto(`/@${member.username}/films`);
  await expect(main.getByRole('link', { name: /The Lantern Harbour/ }).first()).toBeVisible();
  const overflow = await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
