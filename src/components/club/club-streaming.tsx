'use client';

import Link from 'next/link';
import { createContext, useContext, useMemo, useState } from 'react';

import {
  passesStreamingFilter,
  streamingLabel,
  type ClubStreaming,
  type StreamingFilterMode,
} from '@/lib/streaming';
import { cn } from '@/lib/utils';

type Value = {
  streaming: ClubStreaming;
  viewerShares: boolean;
  mode: StreamingFilterMode;
  setMode: (mode: StreamingFilterMode) => void;
};

const Context = createContext<Value | null>(null);

/** Lets every list of films on a club screen share one answer and one filter. */
export function ClubStreamingProvider({
  streaming,
  viewerShares,
  children,
}: {
  streaming: ClubStreaming;
  viewerShares: boolean;
  children: React.ReactNode;
}) {
  const [mode, setMode] = useState<StreamingFilterMode>('any');
  const value = useMemo(() => ({ streaming, viewerShares, mode, setMode }), [streaming, viewerShares, mode]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Whether a film passes the club's streaming filter. Outside a club, everything does. */
export function useStreamingFilter(): { filtering: boolean; passes: (movieId: string) => boolean } {
  const value = useContext(Context);
  return {
    filtering: Boolean(value && value.mode !== 'any'),
    passes: (movieId) => !value || passesStreamingFilter(value.streaming, movieId, value.mode),
  };
}

export function CanStream({ movieId, className }: { movieId: string; className?: string }) {
  const value = useContext(Context);
  const label = value ? streamingLabel(value.streaming, movieId) : null;
  if (!label) return null;
  return (
    <span className={cn('text-xs', value!.streaming.films[movieId] ? 'text-jade' : 'text-dim', className)}>{label}</span>
  );
}

/** The credit JustWatch requires wherever `CanStream` shows without the filter beside it. */
export function StreamingCredit({ className }: { className?: string }) {
  if (!useContext(Context)?.streaming.sharing) return null;
  return <p className={cn('text-xs text-dim', className)}>Streaming data from JustWatch, via TMDB.</p>;
}

/** `movieIds` are the films on this screen, to say how many have not been looked up yet. */
export function StreamingFilter({ movieIds, className }: { movieIds: string[]; className?: string }) {
  const value = useContext(Context);
  if (!value) return null;
  const { streaming, viewerShares, mode, setMode } = value;
  const unchecked = new Set(movieIds.filter((id) => streaming.films[id] === undefined)).size;
  const modes: { key: StreamingFilterMode; label: string }[] = [
    { key: 'any', label: 'Any film' },
    { key: 'someone', label: 'Someone can stream it' },
    ...(streaming.sharing > 1 ? [{ key: 'everyone' as const, label: 'Everyone can stream it' }] : []),
  ];

  return (
    <div className={className}>
      {streaming.sharing ? (
        <div role="group" aria-label="Filter by streaming" className="flex flex-wrap gap-2 text-xs">
          {modes.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={mode === option.key}
              onClick={() => setMode(option.key)}
              className={cn(
                'min-h-11 rounded-full border px-4 transition-colors',
                mode === option.key ? 'border-jade/40 bg-jade/10 text-jade' : 'border-line text-muted hover:text-text',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      <p className={cn('text-xs leading-relaxed text-dim', streaming.sharing > 0 && 'mt-2')}>
        {streaming.sharing ? (
          <>
            {streaming.sharing} of {streaming.members} members have added their services.{' '}
            {mode !== 'any' && unchecked
              ? `${unchecked} ${unchecked === 1 ? 'film has' : 'films have'} not been checked yet. `
              : null}
            Streaming data from JustWatch, via TMDB.{' '}
          </>
        ) : null}
        {!viewerShares ? (
          <Link href="/settings/streaming" className="text-muted underline underline-offset-2 hover:text-text">
            Add your streaming services{streaming.sharing ? '' : ' to see what your club can watch'}
          </Link>
        ) : null}
      </p>
    </div>
  );
}
