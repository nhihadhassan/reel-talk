import type { Page } from '@playwright/test';

import { expect, newMember, test } from './people';

/** Stands in for the browser maker's push service, which tests must not contact. */
async function fakePushService(page: Page) {
  const { origin } = new URL(test.info().project.use.baseURL!);
  await page.context().grantPermissions(['notifications'], { origin });
  await page.addInitScript(() => {
    const KEY = 'test-push-subscription';
    const encode = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const read = () => {
      const saved = localStorage.getItem(KEY);
      if (!saved) return null;
      const { endpoint, key } = JSON.parse(saved);
      return {
        endpoint,
        options: { applicationServerKey: Uint8Array.from(key).buffer },
        toJSON: () => ({
          endpoint,
          keys: { p256dh: encode(new Uint8Array(65).fill(4)), auth: encode(new Uint8Array(16).fill(1)) },
        }),
        unsubscribe: async () => {
          localStorage.removeItem(KEY);
          return true;
        },
      };
    };
    PushManager.prototype.getSubscription = async () => read() as unknown as PushSubscription;
    PushManager.prototype.subscribe = async (options) => {
      const key = [...new Uint8Array(options!.applicationServerKey as ArrayBuffer)];
      localStorage.setItem(
        KEY,
        JSON.stringify({ endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, key }),
      );
      return read() as unknown as PushSubscription;
    };
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
  });
}

test('a member turns reminders on, and the next person on the phone does not get them', async ({ newVisitor }) => {
  const phone = await newVisitor({ phone: true });
  await fakePushService(phone);
  await newMember(phone, 'Ada');
  await phone.goto('/clubs/new');
  await phone.getByLabel('Club name').fill('Reminder Society');
  await phone.getByRole('button', { name: 'Create club' }).click();
  await phone.waitForURL(/\/club\/[^/]+\?welcome=1/);

  const prompt = phone.getByRole('region', { name: 'Never miss a movie night' });
  await prompt.getByRole('button', { name: 'Turn on reminders' }).click();
  await expect(phone.getByText('Reminders are on', { exact: true })).toBeVisible();
  await expect(prompt).toHaveCount(0);

  await phone.goto('/settings/notifications');
  await expect(phone.getByRole('button', { name: 'Send a test' })).toBeVisible();
  const nights = phone.getByRole('group', { name: 'Movie nights' });
  await nights.getByRole('checkbox', { name: 'Email' }).uncheck();
  await phone.getByRole('button', { name: 'Save choices' }).click();
  await expect(phone.getByText('Reminder choices saved')).toBeVisible();
  await phone.reload();
  await expect(nights.getByRole('checkbox', { name: 'Email' })).not.toBeChecked();
  await expect(nights.getByRole('checkbox', { name: 'Device' })).toBeChecked();
  await expect(phone.getByRole('button', { name: 'Turn off' })).toBeVisible();

  await phone.context().clearCookies();
  await newMember(phone, 'Bea');
  await phone.goto('/settings/notifications');
  await expect(phone.getByRole('button', { name: 'Turn on reminders' })).toBeVisible();
  expect(await phone.evaluate(() => localStorage.getItem('test-push-subscription'))).toBeNull();
});

test('a reminder that arrives is shown', async ({ newVisitor }) => {
  const phone = await newVisitor({ phone: true });
  const { origin } = new URL(test.info().project.use.baseURL!);
  const browser = await phone.context().newCDPSession(phone);
  const registered = new Promise<string>((resolve) =>
    browser.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0]) resolve(registrations[0].registrationId);
    }),
  );
  await browser.send('ServiceWorker.enable');
  await phone.goto('/login');
  await phone.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  // The browser GitHub runs refuses every notification, so record what we ask it to show.
  const [worker] = phone.context().serviceWorkers();
  await worker.evaluate(() => {
    const scope = globalThis as unknown as { shown: unknown[]; registration: ServiceWorkerRegistration };
    scope.shown = [];
    scope.registration.showNotification = async (title, options) => {
      scope.shown.push({ title, body: options?.body, tag: options?.tag, data: options?.data });
    };
  });
  await browser.send('ServiceWorker.deliverPushMessage', {
    origin,
    registrationId: await registered,
    data: JSON.stringify({ title: 'Time to vote', body: 'Voting is open', url: '/clubs', tag: 'vote' }),
  });
  await expect
    .poll(() => worker.evaluate(() => (globalThis as unknown as { shown: unknown[] }).shown))
    .toEqual([{ title: 'Time to vote', body: 'Voting is open', tag: 'vote', data: { url: '/clubs' } }]);
});
