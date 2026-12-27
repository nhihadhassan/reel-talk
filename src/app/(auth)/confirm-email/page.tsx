import type { Metadata } from 'next';

import { ConfirmEmail } from '@/components/auth/confirm-email';
import { getCurrentUser } from '@/server/auth/session';

export const metadata: Metadata = {
  title: 'Confirm your email',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

export default async function ConfirmEmailPage() {
  const user = await getCurrentUser();
  return (
    <div>
      <h1 className="text-center text-3xl">Confirm your email</h1>
      <div className="mt-7">
        <ConfirmEmail username={user?.username ?? null} />
      </div>
    </div>
  );
}
