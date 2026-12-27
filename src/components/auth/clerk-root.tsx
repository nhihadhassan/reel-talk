'use client';

import { ClerkFailed, ClerkProvider } from '@clerk/react';

import { FormError } from '@/components/ui/primitives';

/** Loads Clerk only on the pages that need it, wearing Reel Talk's colours. */
export function ClerkRoot({ publishableKey, children }: { publishableKey: string; children: React.ReactNode }) {
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      telemetry={false}
      signInUrl="/login"
      signUpUrl="/signup"
      afterSignOutUrl="/login?signed-out=1"
      appearance={{
        variables: {
          colorPrimary: 'var(--ember)',
          colorPrimaryForeground: 'var(--canvas)',
          colorBackground: 'var(--surface)',
          colorForeground: 'var(--text)',
          colorMuted: 'var(--canvas)',
          colorMutedForeground: 'var(--text-muted)',
          colorInput: 'var(--canvas)',
          colorInputForeground: 'var(--text)',
          colorNeutral: 'var(--text)',
          colorDanger: 'var(--rose)',
          fontFamily: 'inherit',
        },
        elements: { rootBox: { width: '100%' }, cardBox: { width: '100%', boxShadow: 'none' }, footerAction: { display: 'none' }, formFieldInput: { minHeight: '2.75rem', fontSize: '1rem' }, formButtonPrimary: { minHeight: '2.75rem' } },
      }}
    >
      <ClerkFailed>
        <FormError>Sign-in could not load. Check your connection, then reload the page.</FormError>
      </ClerkFailed>
      {children}
    </ClerkProvider>
  );
}
