'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/primitives';
import { useLinkToken } from '@/lib/link-token';
import { confirmEmailAction } from '@/server/actions/account';

const linkClass = 'inline-flex min-h-11 items-center font-medium text-ember hover:underline';

export function ConfirmEmail({ username }: { username: string | null }) {
  const token = useLinkToken();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);

  if (confirmed) {
    return (
      <div role="status" className="space-y-3 text-center text-sm leading-relaxed text-muted">
        <p className="text-base font-medium text-text">Email confirmed</p>
        <p className="break-words">Your account now uses {confirmed}.</p>
        <Link href="/" className={linkClass}>
          Go to Reel Talk
        </Link>
      </div>
    );
  }
  if (!username) {
    return (
      <div className="space-y-3 text-center text-sm leading-relaxed text-muted">
        <p>Sign in on this device first, then open the link in the email again.</p>
        <Link href="/login" className={linkClass}>
          Sign in
        </Link>
      </div>
    );
  }
  if (token === '') {
    return (
      <div className="space-y-3 text-center text-sm leading-relaxed text-muted">
        <p>This link is incomplete. Open it from the email again, or ask for a new one.</p>
        <Link href="/settings/account" className={linkClass}>
          Account settings
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <FormError>{error}</FormError>
      <p className="text-center text-sm text-muted">You are signed in as @{username}.</p>
      <Button
        variant="primary"
        size="lg"
        className="w-full justify-center"
        disabled={pending || token === null}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await confirmEmailAction(token);
            if (result.ok) setConfirmed(result.data.email);
            else setError(result.error);
          })
        }
      >
        {pending ? 'Confirming…' : 'Confirm this email'}
      </Button>
      {error ? (
        <p className="text-center text-sm">
          <Link href="/settings/account" className={linkClass}>
            Account settings
          </Link>
        </p>
      ) : null}
    </div>
  );
}
