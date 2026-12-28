import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ClerkGate } from '@/components/auth/clerk-gate';
import { SignupForm } from '@/components/auth/signup-form';
import { env } from '@/env';
import { loginHref } from '@/lib/links';
import { getCurrentUser } from '@/server/auth/session';
import { getSignUpState } from '@/server/sign-ups';
import { getClubPreviewByInvite } from '@/server/services/clubs';

export const metadata: Metadata = { title: 'Create your account' };
export const dynamic = 'force-dynamic';

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; next?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect('/');

  const { invite, next } = await searchParams;
  const [club, signUps] = await Promise.all([
    invite ? getClubPreviewByInvite(invite) : null,
    getSignUpState(),
  ]);

  return (
    <div>
      {club ? (
        <div className="mb-6 rounded-lg border border-iris/30 bg-iris/[0.08] px-4 py-3 text-center">
          <p className="text-xs font-medium uppercase tracking-wide text-iris">You&apos;re invited</p>
          <p className="mt-1 font-display text-xl">{club.name}</p>
          <p className="mt-0.5 text-xs text-muted">
            Create an account and you&apos;ll join the club straight away.
          </p>
        </div>
      ) : null}

      <h1 className="text-center text-3xl">Start your film diary</h1>
      <p className="mt-2 text-center text-sm text-muted">
        Track what you watch, and run movie night properly.
      </p>

      <div className="mt-7">
        {signUps.open && env.clerk ? (
          <ClerkGate mode="sign-up" publishableKey={env.clerk.publishableKey} inviteCode={invite} next={next} />
        ) : signUps.open ? (
          <SignupForm inviteCode={invite} next={next} />
        ) : (
          <p role="status" className="rounded-lg border border-line bg-surface px-4 py-5 text-center text-sm leading-relaxed text-muted">
            {signUps.message} Existing members can still sign in.
          </p>
        )}
      </div>

      <p className="mt-6 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link href={loginHref(next)} className="inline-flex min-h-11 items-center font-medium text-ember hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
