'use client';

import { useAuth, useClerk, useReverification, useUser } from '@clerk/react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';

import { ClerkRoot } from '@/components/auth/clerk-root';
import { Button } from '@/components/ui/button';
import { Field, FormError, inputClass } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { clerkDeleteAccountAction, clerkSyncEmailAction } from '@/server/actions/clerk';

export function ClerkSignInDetails({ publishableKey, email }: { publishableKey: string; email: string }) {
  return (
    <section>
      <h2 className="text-xl">Email and password</h2>
      <p className="mt-1.5 break-words text-sm text-muted">{email}</p>
      <ClerkRoot publishableKey={publishableKey}>
        <ManageSignIn email={email} />
      </ClerkRoot>
    </section>
  );
}

function ManageSignIn({ email }: { email: string }) {
  const clerk = useClerk();
  const router = useRouter();
  const toast = useToast();
  const { getToken } = useAuth();
  const { isLoaded, isSignedIn, user } = useUser();
  const current = user?.primaryEmailAddress;
  const changed = current?.verification.status === 'verified' && current.emailAddress !== email ? current.emailAddress : null;
  const sent = useRef<string | null>(null);

  useEffect(() => {
    if (!changed || sent.current === changed) return;
    sent.current = changed;
    void getToken({ skipCache: true })
      .then(clerkSyncEmailAction)
      .then((result) => {
        if (result.ok) router.refresh();
        else toast({ message: result.error, tone: 'error' });
      });
  }, [changed, getToken, router, toast]);

  if (isLoaded && !isSignedIn) return <SignInAgain />;
  return (
    <Button variant="outline" size="sm" className="mt-3" disabled={!isLoaded} onClick={() => clerk.openUserProfile()}>
      Change email or password
    </Button>
  );
}

function SignInAgain() {
  return (
    <form action="/api/auth/logout" method="post" className="mt-3">
      <p className="mb-2 text-sm text-muted">Sign in again to change these.</p>
      <Button type="submit" variant="outline" size="sm">
        Sign in again
      </Button>
    </form>
  );
}

export function ClerkDeleteAccount({
  publishableKey,
  ...props
}: {
  publishableKey: string;
  username: string;
  onCancel: () => void;
}) {
  return (
    <ClerkRoot publishableKey={publishableKey}>
      <DeleteForm {...props} />
    </ClerkRoot>
  );
}

function DeleteForm({ username, onCancel }: { username: string; onCancel: () => void }) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const erase = useReverification(async () =>
    clerkDeleteAccountAction(await getToken({ skipCache: true }), confirmation),
  );

  if (isLoaded && !isSignedIn) return <SignInAgain />;
  return (
    <div className="mt-4 space-y-3">
      <FormError>{error}</FormError>
      <Field
        label={`Type "${username}" to confirm`}
        htmlFor="delete-confirmation"
        hint="We may ask for your password or an emailed code as well."
      >
        <input
          id="delete-confirmation"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          className={inputClass}
          autoComplete="off"
        />
      </Field>
      <div className="flex gap-2">
        <Button
          variant="danger"
          disabled={!isLoaded || pending || confirmation.toLowerCase() !== username.toLowerCase()}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              try {
                const result = await erase();
                if (result && 'ok' in result && !result.ok) return setError(result.error);
                // A full load, so nothing of the erased account stays on screen.
                if (result) window.location.assign('/');
              } catch {
                setError('Your account was not deleted. Please try again.');
              }
            })
          }
        >
          Permanently delete my account
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
