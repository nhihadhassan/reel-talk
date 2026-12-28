import { emailedLink, expect, newMember, PASSWORD, signIn, signUp, test } from './people';

test('a visitor signs up, sets up a profile and confirms their email', async ({ newVisitor }) => {
  const page = await newVisitor({ phone: true });
  await page.goto('/signup');
  const member = await signUp(page, 'Ada');

  await page.getByRole('button', { name: 'Start fresh' }).click();
  await page.getByLabel('Bio').fill('Watches everything twice.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Pick four favourites' })).toBeVisible();
  // A reload comes back to the same step.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Pick four favourites' })).toBeVisible();

  await page.goto(await emailedLink(member.email, '/confirm-email'));
  await page.getByRole('button', { name: 'Confirm this email' }).click();
  await expect(page.getByText('Email confirmed')).toBeVisible();
  await page.goto('/settings/account');
  await expect(page.getByText('(not confirmed)')).toHaveCount(0);
  await page.goto(`/@${member.username}`);
  await expect(page.getByText('Watches everything twice.').first()).toBeVisible();
});

test('sign-up refuses a username that is taken', async ({ newVisitor }) => {
  const member = await newMember(await newVisitor(), 'Bo');
  const page = await newVisitor();
  await page.goto('/signup');
  await page.getByLabel('Display name').fill('Copy');
  await page.getByLabel('Username').fill(member.username.toUpperCase());
  await page.getByLabel('Email').fill(`other-${member.email}`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('form button[type=submit]').click();
  await expect(page.getByText('That username is taken.')).toBeVisible();
  await expect(page).toHaveURL(/signup/);
});

test('a member resets a forgotten password', async ({ newVisitor }) => {
  const signedIn = await newVisitor();
  const member = await newMember(signedIn, 'Cy');
  const page = await newVisitor({ phone: true });
  const newPassword = 'browser-test-pass-2';

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
  await page.getByLabel('Email').fill(member.email);
  await page.locator('form button[type=submit]').click();
  await expect(page.getByText('Check your email')).toBeVisible();
  const link = await emailedLink(member.email, '/reset-password');

  await page.goto(link);
  await page.getByLabel('New password').fill(newPassword);
  await page.getByLabel('Type it again').fill(newPassword);
  await page.locator('form button[type=submit]').click();
  await expect(page).not.toHaveURL(/reset-password/);

  // The device that was signed in is signed out, and the old password is dead.
  await signedIn.goto('/settings/account');
  await expect(signedIn).toHaveURL(/login/);
  await signIn(signedIn, member.email, PASSWORD);
  await expect(signedIn.getByText('Those details did not match an account.')).toBeVisible();
  await signIn(signedIn, member.username, newPassword);
  await signedIn.waitForURL((url) => url.pathname === '/');

  // The link works once.
  const again = await newVisitor();
  await again.goto(link);
  await again.getByLabel('New password').fill('browser-test-pass-3');
  await again.getByLabel('Type it again').fill('browser-test-pass-3');
  await again.locator('form button[type=submit]').click();
  await expect(again.getByText(/expired|already|no longer|not valid/i).first()).toBeVisible();
});
