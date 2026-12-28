import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { DeviceReminderSettings } from '@/components/pwa/device-reminder-settings';
import { NotificationSettingsForm } from '@/components/settings/notification-settings-form';
import { getCurrentUser } from '@/server/auth/session';
import { pushPublicKey } from '@/server/services/push';

export const metadata: Metadata = { title: 'Reminders' };
export const dynamic = 'force-dynamic';

export default async function NotificationSettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=/settings/notifications');
  return (
    <div className="max-w-xl space-y-7">
      <h2 className="text-2xl">Reminders</h2>
      <DeviceReminderSettings userId={user.id} publicKey={pushPublicKey()} />
      <NotificationSettingsForm
        preferences={{
          pushMovieNights: user.pushMovieNights,
          pushPicksAndVoting: user.pushPicksAndVoting,
          pushWinnerSelected: user.pushWinnerSelected,
          emailMovieNightReminders: user.emailMovieNightReminders,
          emailPicksAndVoting: user.emailPicksAndVoting,
          emailWinnerSelected: user.emailWinnerSelected,
        }}
      />
    </div>
  );
}
