'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Field, FormError, inputClass } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import {
  changeEmailAction,
  changePasswordAction,
  resendEmailLinkAction,
} from '@/server/actions/account';
import type { ActionResult } from '@/server/errors';

type Editing = 'email' | 'password' | null;

export function SignInDetails({ email, confirmed }: { email: string; confirmed: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState<Editing>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function open(next: Editing) {
    setEditing(next);
    setError(null);
    setFields({});
  }

  function run<T>(action: () => Promise<ActionResult<T>>, done: (data: T) => void) {
    setError(null);
    setFields({});
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        setFields(result.fields ?? {});
        return;
      }
      setEditing(null);
      done(result.data as T);
    });
  }

  return (
    <section>
      <h2 className="text-xl">Email and password</h2>
      <p className="mt-1.5 break-words text-sm text-muted">
        {email}{' '}
        <span className={confirmed ? 'text-dim' : 'font-medium text-ember'}>
          ({confirmed ? 'confirmed' : 'not confirmed'})
        </span>
      </p>
      {sentTo ? (
        <p role="status" className="mt-3 break-words rounded-md bg-surface px-3 py-2 text-sm text-muted">
          We sent a link to {sentTo}. Open it on a device where you are signed in, within a day.
        </p>
      ) : null}

      {editing === null ? (
        <>
          <div className="mt-3">
            <FormError>{error}</FormError>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {confirmed ? null : (
              <Button
                variant="primary"
                size="sm"
                disabled={pending}
                onClick={() => run(resendEmailLinkAction, () => setSentTo(email))}
              >
                {pending ? 'Sending…' : 'Send confirmation link'}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => open('email')}>
              Change email
            </Button>
            <Button variant="outline" size="sm" onClick={() => open('password')}>
              Change password
            </Button>
          </div>
        </>
      ) : (
        <form
          key={editing}
          className="mt-4 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (name: string) => String(data.get(name) ?? '');
            if (editing === 'email') {
              run(
                () => changeEmailAction({ email: value('email'), password: value('password') }),
                (result) => setSentTo(result.email),
              );
              return;
            }
            if (value('newPassword') !== value('repeat')) {
              setError(null);
              setFields({ repeat: 'The two passwords do not match.' });
              return;
            }
            run(
              () =>
                changePasswordAction({
                  password: value('password'),
                  newPassword: value('newPassword'),
                }),
              () => {
                toast({ message: 'Password changed. Other devices were signed out.' });
                router.refresh();
              },
            );
          }}
        >
          <FormError>{error}</FormError>
          {editing === 'email' ? (
            <Field
              label="New email"
              htmlFor="new-email"
              error={fields.email}
              hint="It changes once you open the link we send there."
            >
              <input id="new-email" name="email" type="email" autoComplete="email" required maxLength={254} className={inputClass} />
            </Field>
          ) : null}
          <Field label="Current password" htmlFor="current-password" error={fields.password}>
            <input id="current-password" name="password" type="password" autoComplete="current-password" required className={inputClass} />
          </Field>
          {editing === 'password' ? (
            <>
              <Field label="New password" htmlFor="new-password" error={fields.newPassword} hint="At least 10 characters.">
                <input id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={200} className={inputClass} />
              </Field>
              <Field label="Type it again" htmlFor="repeat-password" error={fields.repeat}>
                <input id="repeat-password" name="repeat" type="password" autoComplete="new-password" required className={inputClass} />
              </Field>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? 'Saving…' : editing === 'email' ? 'Send link' : 'Change password'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => open(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
