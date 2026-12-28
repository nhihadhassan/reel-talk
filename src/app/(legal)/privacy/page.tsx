import type { Metadata } from 'next';
import Link from 'next/link';

import { env } from '@/env';

export const metadata: Metadata = {
  title: 'Privacy policy',
  description: 'How Reel Talk collects, protects and shares account and film activity data.',
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  const clerk = env.clerk !== null;
  return (
    <>
      <h1 className="text-4xl">Privacy policy</h1>
      <p className="text-sm text-dim">Last updated 28 December 2026.</p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong className="text-text">Account details</strong> — your email address, username,
          display name and password (stored only as a scrypt hash, never in readable form).
          {clerk ? ' Clerk, our sign-in service, holds your email, password and sign-in history.' : null}
        </li>
        <li>
          <strong className="text-text">What you create</strong> — diary entries, ratings, likes,
          reviews, tags, lists, watchlist, follows, clubs and club messages.
        </li>
        <li>
          <strong className="text-text">Product analytics</strong> — a named set of events such as
          &ldquo;film logged&rdquo; or &ldquo;vote cast&rdquo;, tied to your account id, so we can
          tell whether the product works. We do not track time spent or build advertising profiles.
        </li>
        <li>
          <strong className="text-text">Streaming services</strong> — if you add them, the services
          you have and your country. Your clubs see how many members can stream a film, not your
          list. In a very small club, someone could work out whether you can stream it.
        </li>
        <li>
          <strong className="text-text">Session data</strong> — a hashed session token and the
          browser user-agent, so you can stay signed in and revoke sessions.
        </li>
        <li>
          <strong className="text-text">Your internet address</strong> — kept for up to two days
          to stop repeated sign-in, sign-up and search attempts.
        </li>
        <li>
          <strong className="text-text">Reminders</strong> — if you turn them on, the address your
          browser gives us for sending notifications to that device. Turning reminders off or
          signing out removes it.
        </li>
      </ul>

      <h2>What we do not do</h2>
      <ul>
        <li>We do not sell your data.</li>
        <li>We do not run third-party advertising or tracking pixels.</li>
        <li>We do not read your private diary entries or private club discussions for analytics.</li>
      </ul>

      <h2>Who can see what</h2>
      <p>
        You control this. Profiles, diary entries, reviews and lists each support public, followers
        only, or private. Clubs are private by default and their discussions are only ever visible
        to members. These rules are enforced on our servers in the database queries themselves, not
        just hidden in the interface — private content does not appear in feeds, search results or
        API responses. The one exception: if another member reports something you wrote, our
        moderators can open that one item while they deal with the report, and each time is
        recorded. See{' '}
        <Link href="/settings/privacy" className="text-ember underline underline-offset-2">
          privacy settings
        </Link>
        .
      </p>

      <h2>Third parties</h2>
      <p>
        Film metadata and artwork come from TMDB. When you view a film page, your browser loads
        poster images from TMDB&apos;s image CDN. We do not send TMDB your identity or your ratings.
      </p>
      <p>
        Vercel hosts Reel Talk, Supabase holds the database and Resend delivers any email Reel Talk
        sends you.
        {clerk
          ? ' Clerk handles signing in: it gets your email address, password, internet address and device details, but nothing you log or write.'
          : null}{' '}
        If you turn on reminders, your browser&apos;s own notification service (run by Apple,
        Google, Mozilla or Microsoft) delivers them. The message is encrypted, so it can see that a
        message was sent to your device, but not what it says. These companies may process
        information outside Canada.
      </p>

      <h2>Deleting your account</h2>
      <p>
        You can delete your account from account settings. This straight away erases your profile,
        email, diary, ratings, reviews, lists, comments, club messages, pictures, follows and
        notifications, and ends every session and reminder. Clubs you own pass to another member, or close if
        nobody is left.{clerk ? ' Your sign-in account at Clerk is deleted too.' : null}
      </p>
      <p>
        Three things stay, without your name or email: your picks, votes, vetoes, attendance and scores in
        past club rounds, shown as &ldquo;Deleted account&rdquo;; reports, including a copy of
        anything that was reported; and our record of moderation decisions. A backup copy may
        hold older data until it is replaced.
      </p>
      <p>
        Accounts deleted before 28 December 2026 kept their reviews and messages under that name.
        If one was yours, email us and we will erase them.
      </p>

      <h2>Your rights</h2>
      <p>
        Depending on where you live you may have the right to access, correct, export or erase your
        personal data. You can download your data from account settings. For anything else, email{' '}
        <a href="mailto:privacy@nhihadhassan.ca" className="text-ember underline underline-offset-2">
          privacy@nhihadhassan.ca
        </a>{' '}
        and we will respond within 30 days. You can also contact the{' '}
        <a href="https://www.priv.gc.ca/en/" className="text-ember underline underline-offset-2">
          Office of the Privacy Commissioner of Canada
        </a>
        .
      </p>

      <h2>Security</h2>
      <p>
        Passwords are hashed with scrypt. Session tokens are stored hashed and expire. All traffic
        is served over HTTPS. Every mutation is authorised server-side, and we rate limit sensitive
        endpoints such as sign-in, signup, reporting and imports.
      </p>
    </>
  );
}
