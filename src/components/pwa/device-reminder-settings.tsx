'use client';

import { useEffect, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { sendTestReminderAction } from '@/server/actions/reminders';

import { deviceAddress, deviceState, turnOff, turnOn, type DeviceState } from './device-reminders';

const EXPLANATION: Record<DeviceState, string> = {
  on: 'On for this device. Signing out turns them off.',
  off: 'Get a notification when a club needs you, even when Reel Talk is closed.',
  install:
    'On iPhone and iPad, add Reel Talk to your Home Screen first: tap Share, then Add to Home Screen. Open it from there and come back to this page.',
  blocked:
    'Notifications are blocked for Reel Talk. Allow them in your browser or phone settings, then reload this page.',
  unsupported: 'This browser cannot show reminders. Email reminders still work.',
};

export function DeviceReminderSettings({ userId, publicKey }: { userId: string; publicKey: string }) {
  const toast = useToast();
  const [state, setState] = useState<DeviceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let current = true;
    void deviceState(userId).then((found) => current && setState(found));
    return () => {
      current = false;
    };
  }, [userId]);

  const change = (action: () => Promise<string | null>, done: string) =>
    startTransition(async () => {
      setError(null);
      const problem = await action();
      setState(await deviceState(userId));
      if (problem) setError(problem);
      else toast({ message: done, tone: 'success' });
    });

  const test = () =>
    startTransition(async () => {
      setError(null);
      const address = await deviceAddress();
      const result = address ? await sendTestReminderAction(address) : null;
      if (result && !result.ok) return setError(result.error);
      if (!result?.data.sent) return setError('The test could not be sent. Turn reminders off and on again.');
      toast({ message: 'Test sent. It should appear in a moment.', tone: 'success' });
    });

  return (
    <section className="space-y-3 rounded-md border border-line p-4" aria-busy={state === null}>
      <h3 className="text-lg">Reminders on this device</h3>
      <p className="min-h-10 text-sm leading-relaxed text-muted">{state ? EXPLANATION[state] : 'Checking this device…'}</p>
      <FormError>{error}</FormError>
      {state === 'off' ? (
        <Button variant="primary" disabled={pending} onClick={() => change(() => turnOn(userId, publicKey), 'Reminders are on')}>
          {pending ? 'Turning on…' : 'Turn on reminders'}
        </Button>
      ) : null}
      {state === 'on' ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={pending} onClick={test}>
            Send a test
          </Button>
          <Button variant="ghost" disabled={pending} onClick={() => change(turnOff, 'Reminders are off')}>
            Turn off
          </Button>
        </div>
      ) : null}
    </section>
  );
}
