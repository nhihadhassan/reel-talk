import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AccountSettings } from '@/components/settings/account-settings';
import { env } from '@/env';
import { getCurrentUser } from '@/server/auth/session';

export const metadata: Metadata = { title: 'Account' };
export const dynamic = 'force-dynamic';

export default async function AccountSettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=/settings/account');
  return (
    <AccountSettings
      email={user.email}
      emailConfirmed={Boolean(user.emailVerifiedAt)}
      username={user.username}
      clerkKey={env.clerk?.publishableKey ?? null}
      createdAt={user.createdAt.toISOString()}
    />
  );
}
