import type { Page } from '@playwright/test';

import { letTheNightPass } from './clock';
import { expect, newMember, signUp, test, type Person } from './people';

// A whole round for three people is a long walk.
test.describe.configure({ timeout: 240_000 });

/** An owner with a new club, and two friends who sign up from its invite link. */
async function clubOfThree(owner: Page, friends: [Page, Page], clubName: string) {
  const ada = await newMember(owner, 'Ada');
  await owner.goto('/clubs/new');
  await owner.getByLabel('Club name').fill(clubName);
  await owner.getByRole('button', { name: 'Create club' }).click();
  await owner.waitForURL(/\/club\/[^/]+\?welcome=1/);
  const club = new URL(owner.url()).pathname;
  const invite = await owner.getByText(/\/join\/\w+$/).first().innerText();

  const join = async (page: Page, name: string): Promise<Person> => {
    await page.goto(invite);
    await page.getByRole('link', { name: 'Create an account and join' }).click();
    await page.waitForURL(/\/signup/);
    const person = await signUp(page, name);
    await expect(page.getByRole('heading', { name: `Welcome to ${clubName}` })).toBeVisible();
    await page.getByRole('button', { name: 'Skip setup' }).click();
    await page.waitForURL(`**${club}?welcome=joined`);
    return person;
  };
  const [bea, cam] = await Promise.all([join(friends[0], 'Bea'), join(friends[1], 'Cam')]);
  return { club, ada, bea, cam };
}

async function startRound(
  owner: Page,
  club: string,
  how: 'Vote' | 'Spin the wheel',
  { ranked = false, vetoes = false } = {},
) {
  await owner.goto(`${club}/round/new`);
  await owner.getByRole('button', { name: 'Customize round settings' }).click();
  const sheet = owner.getByRole('dialog');
  await sheet.getByRole('button', { name: new RegExp(`^${how}`) }).click();
  if (ranked) await sheet.getByRole('button', { name: /^Rank them/ }).click();
  if (vetoes) await sheet.getByRole('checkbox', { name: /^Give everyone one veto/ }).check();
  await sheet.getByRole('button', { name: 'Start choosing' }).click();
  await owner.waitForURL(`**${club}`);
}

/** Picking on a computer happens in a panel on the club page. */
async function pick(page: Page, club: string, film: string) {
  await page.goto(club);
  await page.getByRole('button', { name: 'Pick your movie' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByPlaceholder('Search for a movie…').fill(film);
  await sheet.getByRole('option', { name: film }).click();
  await sheet.getByRole('button', { name: 'Choose this movie' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('#current-pick-title')).toHaveText(film);
}

/** On a phone it has its own screen. */
async function pickOnPhone(page: Page, club: string, film: string) {
  await page.goto(club);
  await page.getByRole('main').getByRole('link', { name: 'Pick your movie' }).click();
  await page.waitForURL(`**${club}/pick`);
  await page.getByRole('main').getByRole('searchbox').fill(film);
  await page.getByRole('option', { name: film }).click();
  await page.getByRole('button', { name: 'Confirm pick' }).click();
}

async function vote(page: Page, club: string, film: string) {
  await page.goto(club);
  await page.getByRole('list', { name: 'Ballot options' }).getByRole('button', { name: film }).click();
  await page.getByRole('button', { name: 'Cast vote' }).click();
  await expect(page.getByRole('heading', { name: 'Your vote is in', level: 3 })).toBeVisible();
}

/** Each star is two buttons, one per half. Screen readers get a slider instead. */
async function rate(page: Page, night: string, halfStars: number) {
  await page.goto(night);
  await expect(page.getByText('Group rating')).toHaveCount(0);
  const stars = page.getByRole('slider', { name: 'Your club rating' }).locator('xpath=..');
  await stars.locator('button').nth(halfStars - 1).click();
  await page.getByRole('button', { name: 'Submit and reveal' }).click();
  await expect(page.getByText('Group rating').first()).toBeVisible();
}

test('three people pick, vote, watch, rate and talk', async ({ newVisitor }) => {
  const [owner, phone, desk] = [await newVisitor(), await newVisitor({ phone: true }), await newVisitor()];
  const { club, bea } = await clubOfThree(owner, [phone, desk], 'Lantern Society');

  await startRound(owner, club, 'Vote');
  await pick(owner, club, 'The Lantern Harbour');
  await pick(desk, club, 'Paper Weather');
  await expect(owner.getByRole('button', { name: 'Waiting for picks' })).toBeDisabled();
  await pickOnPhone(phone, club, 'Nine Quiet Rooms');

  await owner.goto(club);
  await owner.getByRole('button', { name: 'Open voting' }).click();
  await expect(owner.getByRole('heading', { name: 'Cast your vote' })).toBeVisible();
  await vote(owner, club, 'Nine Quiet Rooms');
  await vote(desk, club, 'Nine Quiet Rooms');
  // Nobody sees the count while voting is open.
  await expect(desk.getByText(/\d+ votes?$/)).toHaveCount(0);
  await vote(phone, club, 'Paper Weather');

  await owner.goto(club);
  await owner.getByRole('button', { name: 'Close voting & reveal' }).click();
  const winner = owner.getByRole('dialog', { name: 'Winning film' });
  await expect(winner).toContainText('Nine Quiet Rooms');
  await expect(winner).toContainText('2 votes');
  await winner.getByRole('button', { name: 'Continue to scheduling' }).click();

  await owner.getByRole('button', { name: 'Choose a date' }).click();
  await owner.getByRole('button', { name: 'Schedule movie night' }).click();
  await owner.waitForURL(/\/screening\/[\w-]+$/);
  const night = new URL(owner.url()).pathname;

  await phone.goto(night);
  await phone.getByRole('radio', { name: 'Going' }).click();
  await expect(phone.getByRole('radio', { name: 'Going' })).toBeChecked();
  await desk.goto(night);
  await desk.getByRole('button', { name: "I'm going" }).click();
  await expect(desk.getByRole('button', { name: 'Going', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await letTheNightPass(night.split('/').at(-1)!);
  await owner.goto(night);
  await owner.getByRole('button', { name: 'Mark it watched' }).first().click();
  await expect(owner.getByRole('heading', { name: 'After the film' })).toBeVisible();

  await rate(owner, night, 8);
  await rate(desk, night, 6);
  await rate(phone, night, 10);
  await expect(phone.getByText('4.0', { exact: true }).first()).toBeVisible();

  await phone.getByRole('button', { name: 'I was there' }).click();
  await phone.getByRole('button', { name: 'Add a comment' }).click();
  await phone.locator('#club-discussion-body').fill('The ninth room was my favourite.');
  await phone.getByRole('button', { name: 'Post comment' }).click();
  await expect(phone.getByRole('listitem').filter({ hasText: 'The ninth room was my favourite.' })).toBeVisible();

  await desk.goto(night);
  await desk.getByRole('button', { name: 'I was there' }).click();
  await expect(desk.getByText('The ninth room was my favourite.')).toBeVisible();
  await desk.goto(`${club}/history`);
  await expect(desk.getByText('Nine Quiet Rooms').first()).toBeVisible();

  // The club is private: a stranger learns nothing about it.
  const stranger = await newVisitor();
  for (const path of [club, night, `${club}/history`, `${club}/members`]) {
    const response = await stranger.goto(path);
    const sent = await response!.text();
    for (const secret of ['Nine Quiet Rooms', 'ninth room', bea.username]) expect(sent).not.toContain(secret);
  }
});

test('the wheel chooses for three people', async ({ newVisitor }) => {
  const [owner, phone, desk] = [await newVisitor(), await newVisitor({ phone: true }), await newVisitor()];
  const { club } = await clubOfThree(owner, [phone, desk], 'Copper Society');
  const films = ['Copper Orchard', 'Paper Weather', 'Nine Quiet Rooms'];

  await startRound(owner, club, 'Spin the wheel');
  await pick(owner, club, films[0]!);
  await pick(desk, club, films[1]!);
  await pickOnPhone(phone, club, films[2]!);

  await owner.goto(club);
  await owner.getByRole('link', { name: 'Open the wheel' }).first().click();
  await owner.getByRole('button', { name: 'Spin the wheel' }).click();
  await owner.getByRole('button', { name: 'Skip animation' }).click();
  await expect(owner.getByRole('button', { name: 'Plan movie night' })).toBeVisible();
  const title = await owner.getByRole('main').getByRole('heading', { name: new RegExp(films.join('|')) }).first().innerText();

  // The others get the same result, but only once they choose to look.
  const reveal = new URL(owner.url()).pathname;
  await phone.goto(reveal);
  await expect(phone.getByRole('button', { name: 'Watch the reveal' })).toBeVisible();
  expect(await (await phone.request.get(reveal)).text()).not.toContain(title);
  await phone.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(phone.getByRole('heading', { name: title }).first()).toBeVisible();
});

test('three people rank their picks and one uses a veto', async ({ newVisitor }) => {
  const [owner, phone, desk] = [await newVisitor(), await newVisitor({ phone: true }), await newVisitor()];
  const { club, cam } = await clubOfThree(owner, [phone, desk], 'Orchard Society');

  await startRound(owner, club, 'Vote', { ranked: true, vetoes: true });
  await pick(owner, club, 'Copper Orchard');
  await pick(desk, club, 'Paper Weather');
  await pickOnPhone(phone, club, 'Nine Quiet Rooms');
  await owner.goto(club);
  await owner.getByRole('button', { name: 'Open voting' }).click();
  await expect(owner.getByRole('heading', { name: 'Cast your vote' })).toBeVisible();

  const ballot = (page: Page) => page.getByRole('list', { name: 'Ballot options' });
  const choice = (page: Page, film: string) => ballot(page).getByRole('listitem').filter({ hasText: film }).getByRole('button').first();

  // Owner ranks two; taking the first out moves the second up.
  await choice(owner, 'Copper Orchard').click();
  await choice(owner, 'Nine Quiet Rooms').click();
  await expect(choice(owner, 'Nine Quiet Rooms')).toContainText('#2');
  await choice(owner, 'Copper Orchard').click();
  await expect(choice(owner, 'Nine Quiet Rooms')).toContainText('#1');
  await choice(owner, 'Copper Orchard').click();
  await owner.getByRole('button', { name: 'Cast vote' }).click();
  await expect(owner.getByRole('heading', { name: 'Your vote is in', level: 3 })).toBeVisible();

  // The veto reaches the owner's open page by itself, without a name.
  await desk.goto(club);
  await desk.getByRole('button', { name: 'Veto Nine Quiet Rooms' }).click();
  await expect(desk.getByRole('button', { name: 'Take back your veto of Nine Quiet Rooms' })).toBeVisible();
  await expect(choice(owner, 'Nine Quiet Rooms')).toContainText('Vetoed');
  await expect(choice(owner, 'Nine Quiet Rooms')).toBeDisabled();
  await expect(choice(owner, 'Copper Orchard')).toContainText('#1');
  await expect(owner.getByRole('button', { name: /^Veto / })).toHaveCount(0);
  await expect(owner.getByText('two movies have to stay')).toBeVisible();

  await choice(desk, 'Paper Weather').click();
  await desk.getByRole('button', { name: 'Cast vote' }).click();
  await expect(desk.getByRole('heading', { name: 'Your vote is in', level: 3 })).toBeVisible();
  await phone.goto(club);
  await expect(ballot(phone)).toContainText('Vetoed');
  expect(await (await phone.request.get(club)).text()).not.toMatch(new RegExp(`vetoedBy"?:.{0,40}${cam.username}`));
  await choice(phone, 'Paper Weather').click();
  await choice(phone, 'Copper Orchard').click();
  await phone.getByRole('button', { name: 'Cast vote' }).click();
  await expect(phone.getByRole('heading', { name: 'Your vote is in', level: 3 })).toBeVisible();

  // Two movies left: Paper Weather 2 + 2, Copper Orchard 2 + 1.
  // Closed on a phone-sized screen, where the winner once stayed hidden.
  await owner.setViewportSize({ width: 375, height: 812 });
  await owner.getByRole('button', { name: 'Close voting & reveal' }).click();
  const winner = owner.getByRole('dialog', { name: 'Winning film' });
  await expect(winner).toContainText('Paper Weather');
  await expect(winner).toContainText('4 points');
  await winner.getByRole('button', { name: 'Continue to scheduling' }).click();
  await owner.setViewportSize({ width: 1360, height: 900 });
  await expect(ballot(owner)).toContainText('3points');
});
