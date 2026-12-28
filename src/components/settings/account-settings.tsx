'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { ClerkDeleteAccount, ClerkSignInDetails } from '@/components/settings/clerk-account';
import { SignInDetails } from '@/components/settings/sign-in-details';
import { Button } from '@/components/ui/button';
import { InstallNitrate } from '@/components/pwa/install-nitrate';
import { Field, FormError, inputClass } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { formatDateOnly } from '@/lib/utils';
import { deleteAccountAction, signOutEverywhereAction } from '@/server/actions/auth';

export function AccountSettings({
  email,
  emailConfirmed,
  username,
  createdAt,
  clerkKey,
}: {
  email: string;
  emailConfirmed: boolean;
  username: string;
  createdAt: string;
  /** Clerk's public key when members sign in through Clerk, else null. */
  clerkKey: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [confirmation, setConfirmation] = useState('');
  const [password, setPassword] = useState('');
  const [showDelete, setShowDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="max-w-xl space-y-10">
      <section>
        <h2 className="text-2xl">Account</h2>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between gap-4 border-b border-line pb-2">
            <dt className="text-dim">Username</dt>
            <dd>@{username}</dd>
          </div>
          <div className="flex justify-between gap-4 border-b border-line pb-2">
            <dt className="text-dim">Member since</dt>
            <dd>{formatDateOnly(createdAt.slice(0, 10))}</dd>
          </div>
        </dl>
      </section>

      {clerkKey ? (
        <ClerkSignInDetails publishableKey={clerkKey} email={email} />
      ) : (
        <SignInDetails email={email} confirmed={emailConfirmed} />
      )}

      <section>
        <h2 className="text-xl">Install Reel Talk</h2>
        <p className="mt-1.5 text-sm text-muted">
          Add Reel Talk to your home screen for a full-screen app experience. Personal data still requires a connection.
        </p>
        <InstallNitrate />
      </section>

      <section>
        <h2 className="text-xl">Sessions</h2>
        <p className="mt-1.5 text-sm text-muted">
          Signs you out on every device, including this one.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await signOutEverywhereAction();
              if (!result.ok) {
                toast({ message: result.error, tone: 'error' });
                return;
              }
              router.push(clerkKey ? '/login?signed-out=1' : '/login');
              router.refresh();
            })
          }
        >
          Sign out everywhere
        </Button>
      </section>

      <section>
        <h2 className="text-xl">Your data</h2>
        <p className="mt-1.5 text-sm text-muted">
          Everything you log is yours. Read how we handle it in the{' '}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-ember">
            privacy policy
          </Link>
          .
        </p>
        <a
          href="/api/account/export"
          download
          className="mt-4 inline-flex min-h-11 items-center justify-center rounded-md bg-ember px-4 text-sm font-semibold text-canvas transition-opacity hover:opacity-90"
        >
          Download my Reel Talk archive
        </a>
        <p className="mt-2 text-xs leading-relaxed text-dim">
          A private ZIP with versioned Reel Talk JSON, readable CSVs, Letterboxd-compatible files, your club contributions, and a manifest.
        </p>
      </section>

      <section className="rounded-lg border border-rose/25 p-4">
        <h2 className="text-xl text-rose">Delete account</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          This erases your profile, diary, ratings, reviews, lists, comments, club messages and
          pictures, and signs you out everywhere. Clubs you own pass to another member. Past club
          rounds keep your picks, votes, vetoes, attendance and scores under &ldquo;Deleted account&rdquo;.
          This cannot be undone.
        </p>
        <p className="mt-3 rounded-md bg-surface px-3 py-2 text-sm text-muted">
          Before deleting, <a href="/api/account/export" download className="font-medium text-text underline underline-offset-2 hover:text-ember">download your archive</a>. Exporting does not change your account.
        </p>

        {showDelete && clerkKey ? (
          <ClerkDeleteAccount publishableKey={clerkKey} username={username} onCancel={() => setShowDelete(false)} />
        ) : showDelete ? (
          <div className="mt-4 space-y-3">
            <FormError>{error}</FormError>
            <Field label={`Type "${username}" to confirm`} htmlFor="delete-confirmation">
              <input
                id="delete-confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <Field label="Your password" htmlFor="delete-password">
              <input
                id="delete-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={inputClass}
                autoComplete="current-password"
              />
            </Field>
            <div className="flex gap-2">
              <Button
                variant="danger"
                disabled={
                  pending || !password || confirmation.toLowerCase() !== username.toLowerCase()
                }
                onClick={() =>
                  startTransition(async () => {
                    const result = await deleteAccountAction({ confirmation, password });
                    if (!result.ok) {
                      setError(result.error);
                      return;
                    }
                    router.push('/');
                    router.refresh();
                  })
                }
              >
                Permanently delete my account
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setShowDelete(false);
                  setPassword('');
                  setError(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="danger" size="sm" className="mt-3" onClick={() => setShowDelete(true)}>
            Delete my account
          </Button>
        )}
      </section>
    </div>
  );
}
