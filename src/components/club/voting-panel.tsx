'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { CanStream, StreamingCredit } from '@/components/club/club-streaming';
import { Poster } from '@/components/film/poster';
import { CheckIcon } from '@/components/ui/icons';
import { useToast } from '@/components/ui/toast';
import { Avatar } from '@/components/user/avatar';
import { scoreLabel, type VoteMethod } from '@/lib/ballot';
import { cn, formatRuntime, pluralize } from '@/lib/utils';
import { castVoteAction, setVetoAction } from '@/server/actions/clubs';

type Nominee = {
  id: string;
  voteCount: number;
  vetoed: boolean;
  vetoedByViewer: boolean;
  pitch: string | null;
  nominatedBy: { id: string; username: string; displayName: string; avatarAssetId: string | null };
  movie: {
    id: string;
    slug: string;
    title: string;
    year: number | null;
    posterPath: string | null;
    runtime: number | null;
  };
};

/**
 * Voting is blind: totals are not sent to the client at all while a round is
 * open, so there is nothing to inspect and nothing to anchor on. Members can
 * change their vote until the round closes.
 *
 * In a ranked round, tapping movies in order builds the ranking and tapping one
 * again takes it out. A veto shows on everyone's ballot, without a name.
 */
export function VotingPanel({
  clubId,
  roundId,
  status,
  totalsVisible,
  voteMethod,
  vetoesAllowed,
  viewerVoted,
  viewerBallot,
  memberCount,
  winnerNominationId,
  nominations,
}: {
  clubId: string;
  roundId: string;
  status: string;
  totalsVisible: boolean;
  voteMethod: VoteMethod;
  vetoesAllowed: boolean;
  viewerVoted: boolean;
  viewerBallot: string[];
  memberCount: number;
  winnerNominationId: string | null;
  nominations: Nominee[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [choices, setChoices] = useState(viewerBallot);
  const [pending, startTransition] = useTransition();

  const open = status === 'voting_open';
  const ranked = voteMethod === 'ranked';
  const remaining = nominations.filter((n) => !n.vetoed);
  // A veto can land while someone is choosing, so it is applied on every draw.
  const ballot = choices.filter((id) => remaining.some((n) => n.id === id));
  const viewerVeto = nominations.find((n) => n.vetoedByViewer) ?? null;
  const canVeto = open && vetoesAllowed && !viewerVeto && remaining.length > 2;
  const total = nominations.reduce((sum, n) => sum + n.voteCount, 0);

  function choose(id: string) {
    if (!ranked) return setChoices([id]);
    setChoices(ballot.includes(id) ? ballot.filter((choice) => choice !== id) : [...ballot, id]);
  }

  function vote() {
    if (!open || !ballot.length) return;
    startTransition(async () => {
      const result = await castVoteAction({ roundId, choices: ballot, clubId });
      toast(result.ok ? { message: 'Vote counted', tone: 'success' } : { message: result.error, tone: 'error' });
      // Refresh after a refusal too: the ballot on screen was out of date.
      router.refresh();
    });
  }

  function veto(nominationId: string | null) {
    startTransition(async () => {
      const result = await setVetoAction({ roundId, nominationId, clubId });
      if (!result.ok) toast({ message: result.error, tone: 'error' });
      else toast({ message: nominationId ? 'Vetoed. It is off the ballot.' : 'Veto taken back', tone: 'success' });
      router.refresh();
    });
  }

  const instructions = ranked
    ? 'Tap the movies in order, favourite first. Rank as many as you like.'
    : 'Choose one of the movies below.';

  return (
    <div>
      <div className="mb-4 rounded-lg border border-iris/40 bg-iris/[0.06] p-4 sm:p-5">
        <p className="eyebrow text-iris">{!open ? 'The result' : viewerVoted ? 'Your vote' : 'Your turn'}</p>
        <h3 className="mt-1 text-2xl">
          {open ? (viewerVoted ? 'Your vote is in' : 'Cast your vote') : 'Voting complete'}
        </h3>
        <p className="mt-1.5 text-sm text-muted">
          {open
            ? viewerVoted
              ? 'You can change it until voting closes.'
              : `${instructions} Totals stay hidden until voting ends, and ${pluralize(memberCount, 'member')} can vote.`
            : totalsVisible
              ? ranked
                ? 'Counted in points: the higher a movie was ranked, the more it got.'
                : `${pluralize(total, 'vote')} cast.`
              : 'Voting has closed.'}
        </p>
        {open && vetoesAllowed ? (
          <p className="mt-1.5 text-sm text-muted">
            {viewerVeto
              ? 'You have used your veto. You can take it back until voting closes.'
              : canVeto
                ? 'You also have one veto, which takes a movie off the ballot. Nobody sees whose it was.'
                : 'No more vetoes: two movies have to stay on the ballot.'}
          </p>
        ) : null}
      </div>

      <ul className="grid gap-3 sm:grid-cols-2" aria-label="Ballot options">
        {nominations.map((nominee) => {
          const place = ballot.indexOf(nominee.id);
          const isSelected = place !== -1;
          const isWinner = winnerNominationId === nominee.id;
          const share = totalsVisible && total > 0 ? (nominee.voteCount / total) * 100 : 0;

          return (
            <li key={nominee.id} className="flex flex-col">
              <button
                type="button"
                aria-pressed={open ? isSelected : undefined}
                disabled={!open || pending || nominee.vetoed}
                onClick={() => choose(nominee.id)}
                className={cn(
                  'relative flex w-full flex-1 gap-4 overflow-hidden rounded-xl border p-3 text-left transition-[border-color,transform] active:scale-[0.99]',
                  isWinner
                    ? 'border-iris/60 bg-iris/[0.08]'
                    : isSelected
                      ? 'border-iris/40'
                      : 'border-line',
                  nominee.vetoed && 'opacity-55',
                )}
              >
                {totalsVisible ? (
                  <div
                    aria-hidden
                    className="absolute inset-y-0 left-0 bg-iris/[0.07]"
                    style={{ width: `${share}%` }}
                  />
                ) : null}

                <div className="relative w-24 shrink-0 sm:w-20">
                  <Poster film={nominee.movie} size="sm" linked={false} />
                </div>

                <div className="relative min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{nominee.movie.title}</p>
                      <p className="text-xs text-dim tabular">
                        {nominee.movie.year}
                        {nominee.movie.runtime ? ` · ${formatRuntime(nominee.movie.runtime)}` : ''}
                      </p>
                      <CanStream movieId={nominee.movie.id} className="mt-0.5 block" />
                    </div>
                    {nominee.vetoed ? (
                      <span className="shrink-0 rounded-xs border border-line-strong px-2 py-0.5 text-xs font-medium text-muted">
                        Vetoed
                      </span>
                    ) : totalsVisible ? (
                      <span className="shrink-0 text-right">
                        <span className="block font-display text-xl leading-none tabular">
                          {nominee.voteCount}
                        </span>
                        <span className="text-xs text-dim">
                          {scoreLabel(voteMethod, nominee.voteCount).split(' ')[1]}
                        </span>
                      </span>
                    ) : null}
                  </div>

                  {nominee.pitch ? (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">
                      “{nominee.pitch}”
                    </p>
                  ) : null}

                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
                      <Avatar user={nominee.nominatedBy} size="xs" />
                      <span className="truncate">{nominee.nominatedBy.displayName}</span>
                    </span>
                    {open && isSelected ? (
                      ranked ? (
                        <span className="shrink-0 rounded-full bg-iris/15 px-2.5 py-1 text-xs font-semibold text-iris tabular">
                          <span className="sr-only">Your number </span>
                          <span aria-hidden>#</span>
                          {place + 1}
                        </span>
                      ) : (
                        <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-iris"><CheckIcon className="h-3.5 w-3.5" />Selected</span>
                      )
                    ) : isWinner ? (
                      <span className="shrink-0 rounded-xs bg-iris/15 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-iris">
                        Winner
                      </span>
                    ) : null}
                  </div>
                </div>
              </button>
              {open && (nominee.vetoedByViewer || (canVeto && !nominee.vetoed)) ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => veto(nominee.vetoedByViewer ? null : nominee.id)}
                  aria-label={
                    nominee.vetoedByViewer
                      ? `Take back your veto of ${nominee.movie.title}`
                      : `Veto ${nominee.movie.title}`
                  }
                  className="min-h-11 self-end px-2 text-xs font-medium text-muted underline-offset-2 hover:text-text hover:underline disabled:opacity-50"
                >
                  {nominee.vetoedByViewer ? 'Take back veto' : 'Veto'}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <StreamingCredit className="mt-3" />
      {open ? (
        <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 mt-5 flex justify-center md:bottom-3">
          <button
            type="button"
            disabled={!ballot.length || pending}
            onClick={vote}
            className="min-h-12 rounded-lg bg-ember px-6 text-sm font-medium text-inverse shadow-pop transition-[background-color,transform] hover:bg-ember-soft active:scale-[0.98] disabled:opacity-50"
          >
            {pending ? 'Saving…' : viewerVoted ? 'Change vote' : 'Cast vote'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
