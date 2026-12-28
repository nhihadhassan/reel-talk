import { describe, expect, it } from 'vitest';

import { isPushEndpoint, phoneReminder } from './reminders';

describe('push addresses', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://web.push.apple.com/QAbc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=abc',
  ])('accepts %s', (address) => expect(isPushEndpoint(address)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user:pass@fcm.googleapis.com/abc',
    'https://fcm.googleapis.com.example.com/abc',
    'https://evil-notify.windows.com.example/abc',
    'https://evilpush.apple.com/abc',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/abc',
    'not an address',
    `https://fcm.googleapis.com/${'a'.repeat(1100)}`,
  ])('refuses %s', (address) => expect(isPushEndpoint(address)).toBe(false));
});

it('buzzes phones for club moments only', () => {
  expect(phoneReminder('club_screening_reminder')?.kind).toBe('movieNights');
  expect(phoneReminder('club_voting_ending')?.kind).toBe('picksAndVoting');
  expect(phoneReminder('review_liked')).toBeNull();
  expect(phoneReminder('constructor')).toBeNull();
});
