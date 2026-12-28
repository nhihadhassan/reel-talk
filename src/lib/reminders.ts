/**
 * What may reach a member's phone. Everything else stays in the app: likes,
 * comments and people joining are not worth a buzz.
 */
export type ReminderKind = 'movieNights' | 'picksAndVoting' | 'winnerSelected';

const PHONE_REMINDERS: Record<string, { kind: ReminderKind; title: string }> = {
  club_screening_scheduled: { kind: 'movieNights', title: 'Movie night plans' },
  club_screening_reminder: { kind: 'movieNights', title: 'Movie night is coming up' },
  club_nominations_opened: { kind: 'picksAndVoting', title: 'Time to pick' },
  club_pick_deadline_extended: { kind: 'picksAndVoting', title: 'More time to pick' },
  club_voting_opened: { kind: 'picksAndVoting', title: 'Time to vote' },
  club_voting_ending: { kind: 'picksAndVoting', title: 'Last call to vote' },
  club_winner_selected: { kind: 'winnerSelected', title: 'The movie is chosen' },
};

export function phoneReminder(type: string): { kind: ReminderKind; title: string } | null {
  return Object.hasOwn(PHONE_REMINDERS, type) ? PHONE_REMINDERS[type] : null;
}

/** The services browsers use to deliver to a device. */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com'];

/**
 * The address comes from the browser and our server posts to it, so it must be
 * a real push service and never an address of somebody's choosing.
 */
export function isPushEndpoint(value: string): boolean {
  if (value.length > 1024) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    (PUSH_HOSTS.includes(url.hostname) ||
      PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)))
  );
}
