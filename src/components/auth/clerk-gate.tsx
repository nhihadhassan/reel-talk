'use client';

import { ClerkLoading, SignIn, SignUp, useAuth, useClerk } from '@clerk/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';

import { ClerkRoot } from '@/components/auth/clerk-root';
import { Button } from '@/components/ui/button';
import { Field, FormError, inputClass, Skeleton } from '@/components/ui/primitives';
import { internalPath, loginHref, signupHref } from '@/lib/links';
import {
  clerkJoinAction,
  clerkSignInAction,
  clerkSignUpAction,
  type ClerkSignInStep,
} from '@/server/actions/clerk';
import type { ActionResult } from '@/server/errors';

type Props = {
  mode: 'sign-in' | 'sign-up';
  next?: string;
  inviteCode?: string;
  /** Arrived by signing out, so finish that at Clerk instead of signing straight back in. */
  signedOut?: boolean;
};

export function ClerkGate({ publishableKey, ...props }: Props & { publishableKey: string }) {
  return (
    <ClerkRoot publishableKey={publishableKey}>
      <ClerkLoading>
        <Skeleton className="h-80 w-full" />
      </ClerkLoading>
      <Gate {...props} />
    </ClerkRoot>
  );
}

function Gate({ mode, next, inviteCode, signedOut }: Props) {
  const router = useRouter();
  const clerk = useClerk();
  const { isLoaded, isSignedIn, sessionId, getToken } = useAuth();
  const [step, setStep] = useState<ClerkSignInStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const [leaving, setLeaving] = useState(Boolean(signedOut));
  const started = useRef<string | null>(null);

  const run = useCallback(
    (action: (token: string | null) => Promise<ActionResult<ClerkSignInStep>>) => {
      setError(null);
      setFields({});
      startTransition(async () => {
        const result = await getToken({ skipCache: true })
          .then(action)
          .catch(() => ({ ok: false as const, error: 'We could not reach Reel Talk. Try again.', code: 'network' }));
        if (!result.ok) {
          setError(result.error);
          setFields(('fields' in result && result.fields) || {});
          return;
        }
        if (result.data.step === 'done') {
          router.replace(internalPath(next) ?? result.data.next);
          router.refresh();
        }
        setStep(result.data);
      });
    },
    [getToken, next, router],
  );

  useEffect(() => {
    if (!isLoaded) return;
    if (leaving) {
      if (!isSignedIn) return setLeaving(false);
      void clerk.signOut({ redirectUrl: loginHref(next) });
      return;
    }
    if (!isSignedIn || !sessionId || started.current === sessionId) return;
    started.current = sessionId;
    run(clerkSignInAction);
  }, [clerk, isLoaded, isSignedIn, leaving, next, run, sessionId]);

  if (!isLoaded) return null;

  if (step?.step === 'closed') return <Notice>{step.message} Existing members can still sign in.</Notice>;

  if (!isSignedIn) {
    const here = mode === 'sign-in' ? loginHref(next) : signupHref(next, inviteCode);
    const shared = { routing: 'hash' as const, signInUrl: loginHref(next), signUpUrl: signupHref(next, inviteCode) };
    // `withSignUp` lets in members who are not at Clerk yet; new people are stopped by the limit on our side.
    return mode === 'sign-in' ? (
      <SignIn {...shared} withSignUp forceRedirectUrl={here} signUpForceRedirectUrl={here} />
    ) : (
      <SignUp {...shared} forceRedirectUrl={here} signInForceRedirectUrl={here} />
    );
  }

  const other = (
    <p className="text-center text-sm">
      <button
        type="button"
        className="inline-flex min-h-11 items-center text-muted underline underline-offset-2 hover:text-text"
        onClick={() => void clerk.signOut({ redirectUrl: loginHref(next) })}
      >
        Use a different email
      </button>
    </p>
  );

  if (step?.step === 'needs-password') {
    return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const password = String(new FormData(event.currentTarget).get('password') ?? '');
          run((token) => clerkJoinAction(token, password));
        }}
      >
        <Notice>
          One last check. Enter the password you used on Reel Talk before, to connect your diary to {step.email}.
        </Notice>
        <FormError>{error}</FormError>
        <Field label="Your old Reel Talk password" htmlFor="password" error={fields.password}>
          <input id="password" name="password" type="password" autoComplete="current-password" required autoFocus maxLength={200} className={inputClass} />
        </Field>
        <Button type="submit" variant="primary" size="lg" disabled={pending} className="w-full justify-center">
          {pending ? 'Checking…' : 'Connect my account'}
        </Button>
        <p className="text-center text-sm">
          <Link href="/forgot-password" className="inline-flex min-h-11 items-center text-muted underline underline-offset-2 hover:text-text">
            Forgot that password?
          </Link>
        </p>
        {other}
      </form>
    );
  }

  if (step?.step === 'needs-profile') {
    return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const profile = {
            displayName: String(data.get('displayName') ?? ''),
            username: String(data.get('username') ?? ''),
            inviteCode,
          };
          run((token) => clerkSignUpAction(token, profile));
        }}
      >
        <Notice>
          {step.email} is new here. If you already have a Reel Talk account, use the email it was made with.
        </Notice>
        <FormError>{error}</FormError>
        <Field label="Display name" htmlFor="displayName" error={fields.displayName}>
          <input id="displayName" name="displayName" autoComplete="name" required maxLength={50} autoFocus className={inputClass} />
        </Field>
        <Field label="Username" htmlFor="username" error={fields.username} hint="Letters, numbers and underscores.">
          <input id="username" name="username" autoComplete="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]+" className={inputClass} />
        </Field>
        <Button type="submit" variant="primary" size="lg" disabled={pending} className="w-full justify-center">
          {pending ? 'Creating account…' : 'Create account'}
        </Button>
        {other}
      </form>
    );
  }

  if (error) {
    return (
      <div className="space-y-3">
        <FormError>{error}</FormError>
        <Button variant="primary" size="lg" disabled={pending} className="w-full justify-center" onClick={() => run(clerkSignInAction)}>
          {pending ? 'Signing in…' : 'Try again'}
        </Button>
        {other}
      </div>
    );
  }
  return (
    <p role="status" className="text-center text-sm text-muted">
      {leaving ? 'Signing out…' : 'Signing in…'}
    </p>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="break-words rounded-md bg-surface px-3 py-2 text-sm text-muted">
      {children}
    </p>
  );
}
