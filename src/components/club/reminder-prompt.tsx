'use client';

import Link from 'next/link';
import { useEffect, useState, useTransition } from 'react';

import {
  deviceState,
  dismissPrompt,
  promptDismissed,
  turnOn,
  type DeviceState,
} from '@/components/pwa/device-reminders';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';

/** Offers reminders where they make sense, once. Saying no puts it away for good. */
export function ReminderPrompt({ userId, publicKey }: { userId: string; publicKey: string }) {
  const toast = useToast();
  const [state, setState] = useState<DeviceState | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (promptDismissed()) return;
    let current = true;
    void deviceState(userId).then((found) => current && setState(found));
    return () => {
      current = false;
    };
  }, [userId]);

  if (state !== 'off' && state !== 'install') return null;

  const dismiss = () => {
    dismissPrompt();
    setState(null);
  };

  return (
    <section aria-labelledby="reminder-prompt" className="rounded-xl border border-line p-4">
      <h2 id="reminder-prompt" className="text-lg">
        Never miss a movie night
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted">
        Get a reminder on this phone for movie nights, and when it is time to pick or vote.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {state === 'install' ? (
          <Button asChild variant="outline">
            <Link href="/settings/notifications">Show me how</Link>
          </Button>
        ) : (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const problem = await turnOn(userId, publicKey);
                if (problem) toast({ message: problem, tone: 'error' });
                else toast({ message: 'Reminders are on', tone: 'success' });
                setState(await deviceState(userId));
              })
            }
          >
            {pending ? 'Turning on…' : 'Turn on reminders'}
          </Button>
        )}
        <Button variant="ghost" onClick={dismiss}>
          No thanks
        </Button>
      </div>
    </section>
  );
}
