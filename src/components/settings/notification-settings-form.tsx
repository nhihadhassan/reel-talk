'use client';

import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { updateNotificationPreferencesAction } from '@/server/actions/profile';

type Preferences = Parameters<typeof updateNotificationPreferencesAction>[0];

const ROWS: { label: string; hint: string; push: keyof Preferences; email: keyof Preferences }[] = [
  {
    label: 'Movie nights',
    hint: 'A reminder within a day of the night. Devices also hear when it is planned, moved or cancelled.',
    push: 'pushMovieNights',
    email: 'emailMovieNightReminders',
  },
  {
    label: 'Picks and voting',
    hint: 'When it is time to pick or vote. Devices also get a last call before it closes.',
    push: 'pushPicksAndVoting',
    email: 'emailPicksAndVoting',
  },
  {
    label: 'Winning film',
    hint: 'When your club settles on what to watch.',
    push: 'pushWinnerSelected',
    email: 'emailWinnerSelected',
  },
];

export function NotificationSettingsForm({ preferences }: { preferences: Preferences }) {
  const toast = useToast();
  const [value, setValue] = useState(preferences);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await updateNotificationPreferencesAction(value);
          if (!result.ok) return setError(result.error);
          toast({ message: 'Reminder choices saved', tone: 'success' });
        });
      }}
    >
      <header>
        <h3 className="text-lg">What to hear about</h3>
        <p className="mt-1.5 text-sm text-muted">
          Everything still appears in the app unless you mute the club.
        </p>
      </header>
      <FormError>{error}</FormError>
      <div className="space-y-2.5">
        {ROWS.map((row) => (
          <fieldset
            key={row.push}
            className="rounded-md border border-line px-3 pb-1 pt-3 sm:flex sm:items-center sm:justify-between sm:gap-4 sm:pb-3"
          >
            <legend className="sr-only">{row.label}</legend>
            <div>
              <p className="text-sm font-medium" aria-hidden>
                {row.label}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-dim">{row.hint}</p>
            </div>
            <div className="flex shrink-0 gap-6 sm:gap-4">
              {([['Device', row.push], ['Email', row.email]] as const).map(([where, key]) => (
                <label key={key} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={value[key]}
                    onChange={(event) => setValue((current) => ({ ...current, [key]: event.target.checked }))}
                    className="h-5 w-5 accent-[var(--ember)]"
                  />
                  {where}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save choices'}
        </Button>
      </div>
    </form>
  );
}
