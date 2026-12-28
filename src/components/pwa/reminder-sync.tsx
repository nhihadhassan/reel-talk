'use client';

import { useEffect } from 'react';

import { keepInStep } from './device-reminders';

export function ReminderSync({ userId, publicKey }: { userId: string; publicKey: string }) {
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') void keepInStep(userId, publicKey).catch(() => undefined);
  }, [userId, publicKey]);
  return null;
}
