import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ClerkGate } from '@/components/auth/clerk-gate';
import { LoginForm } from '@/components/auth/login-form';
import { env } from '@/env';
import { signupHref } from '@/lib/links';
import { getCurrentUser } from '@/server/auth/session';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; 'signed-out'?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect('/');
  const { next, 'signed-out': signedOut } = await searchParams;

  if (env.clerk) {
    return (
      <div>
        <h1 className="text-center text-3xl">Welcome back</h1>
        <p className="mt-2 text-center text-sm text-muted">
          Sign in with your email address, not your username.
        </p>
        <div className="mt-7">
          <ClerkGate mode="sign-in" publishableKey={env.clerk.publishableKey} next={next} signedOut={Boolean(signedOut)} />
        </div>
        <p className="mt-4 text-center text-sm text-muted">
          New here?{' '}
          <Link href={signupHref(next)} className="inline-flex min-h-11 items-center font-medium text-ember hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-center text-3xl">Welcome back</h1>
      <p className="mt-2 text-center text-sm text-muted">
        Pick up your diary where you left it.
      </p>
      <div className="mt-7">
        <LoginForm next={next} />
      </div>
      <p className="mt-3 text-center text-sm">
        <Link href="/forgot-password" className="inline-flex min-h-11 items-center text-muted underline underline-offset-2 hover:text-text">
          Forgot your password?
        </Link>
      </p>
      <p className="mt-1 text-center text-sm text-muted">
        New here?{' '}
        <Link href={signupHref(next)} className="inline-flex min-h-11 items-center font-medium text-ember hover:underline">
          Create an account
        </Link>
      </p>
    </div>
  );
}
