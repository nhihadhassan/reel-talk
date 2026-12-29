'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { UploadIcon } from '@/components/ui/icons';
import { FormError } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import {
  IMPORT_SOURCES,
  ImportFileError,
  openFiles,
  readExport,
  type ImportFile,
  type ImportReading,
  type ListMeaning,
} from '@/lib/import';
import { posterUrl } from '@/lib/images';
import { VISIBILITY_HINTS, VISIBILITY_LABELS, type Visibility } from '@/lib/types';
import { cn, pluralize } from '@/lib/utils';
import {
  confirmImportAction,
  matchImportSliceAction,
  resolveImportRowAction,
  startImportAction,
} from '@/server/actions/import';

type Row = {
  id: string;
  kind: string;
  rawTitle: string;
  rawYear: number | null;
  matchStatus: string;
  confidence: number | null;
  error: string | null;
  candidates: { providerId: string; title: string; year: number | null; posterPath: string | null }[];
  matched: { title: string; year: number | null; posterPath: string | null; slug: string } | null;
};

type Batch = {
  id: string;
  status: string;
  counts: Record<string, number>;
  totals: Record<string, number>;
  /** Set once an import has started, so resuming keeps the same audience. */
  visibility: Visibility | null;
  rows: Row[];
};

/** A server action takes 4 MB, and the rows travel in one. */
const MAX_UPLOAD = 3_800_000;

const HOW_TO_EXPORT: [string, string][] = [
  ['Letterboxd', 'Settings → Data → Export your data. Choose the zip.'],
  ['IMDb', 'Open Your ratings, then your watchlist, and choose Export on each. Choose the CSV files.'],
  ['Trakt', 'Settings → Data → Export now. Choose the zip.'],
  ['Simkl', 'Apps → Export. Choose the zip or the CSV.'],
  [
    'TV Time',
    'TV Time has closed, so this needs the export you saved. If its zip asks for a password, unzip it first and choose the files inside.',
  ],
];

/**
 * Upload → parse → match → preview → resolve → confirm → import → summary.
 *
 * Matching is driven from here in slices so a 2,000-film export shows steady
 * progress instead of a spinner that might be a timeout.
 */
export function ImportWizard({
  initialBatch,
  defaultVisibility,
  returnTo = null,
}: {
  initialBatch: Batch | null;
  defaultVisibility: Visibility;
  returnTo?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState<Batch | null>(initialBatch);
  const [error, setError] = useState<string | null>(null);
  const [matching, setMatching] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [importRemaining, setImportRemaining] = useState<number | null>(null);
  const [summary, setSummary] = useState<Record<string, number> | null>(
    initialBatch?.status === 'completed' ? initialBatch.totals : null,
  );
  const [reading, setReading] = useState<ImportReading | null>(null);
  const [asking, setAsking] = useState<{ files: ImportFile[]; lists: string[] } | null>(null);
  const [opening, setOpening] = useState(false);
  const [picked, setPicked] = useState<Visibility | null>(null);
  const visibility = picked ?? batch?.visibility ?? defaultVisibility;
  const [pending, startTransition] = useTransition();

  /**
   * Re-sync from the server when the batch we were given actually changes.
   *
   * `useState(initialBatch)` seeds once and then ignores the prop forever. When
   * matching finishes, the loop calls `router.replace`, the server re-renders
   * with `status: 'preview'` — and without this the component would sit on its
   * stale `matching` state showing "Finishing up." until the user reloaded by
   * hand. Comparing during render rather than in an effect avoids rendering the
   * wrong screen for a frame.
   */
  const serverSignature = `${initialBatch?.id ?? ''}:${initialBatch?.status ?? ''}`;
  const [syncedSignature, setSyncedSignature] = useState(serverSignature);
  if (serverSignature !== syncedSignature) {
    setSyncedSignature(serverSignature);
    setBatch(initialBatch);
    setSummary(initialBatch?.status === 'completed' ? initialBatch.totals : null);
  }

  const batchId = batch?.id ?? null;
  const isMatching = batch?.status === 'matching';

  /**
   * Drives the matching loop while a batch is still resolving.
   *
   * The dependencies are deliberately the batch *id* and status rather than the
   * batch object, and `matching` is deliberately absent: this effect calls
   * `setMatching` and `setRemaining`, so depending on either would re-run the
   * effect, fire the cleanup, and cancel the loop it had just started. That bug
   * stopped every import dead after exactly one slice.
   */
  useEffect(() => {
    if (!batchId || !isMatching) return;
    let cancelled = false;

    async function loop() {
      setMatching(true);
      let previous = Infinity;
      for (;;) {
        const result = await matchImportSliceAction(batchId!);
        if (cancelled) return;
        if (!result.ok) {
          setError(result.error);
          break;
        }
        setRemaining(result.data.remaining);
        setTotal((current) => current ?? result.data.remaining);
        if (result.data.remaining === 0) break;
        // Every row leaves `pending` one way or another, even when matching
        // fails, so a slice that changes nothing means something is wrong
        // server-side. Stop rather than spin forever.
        if (result.data.remaining >= previous) {
          setError('Matching stopped making progress. Reload to pick up where it left off.');
          break;
        }
        previous = result.data.remaining;
      }
      setMatching(false);
      if (cancelled) return;
      // One or the other, never both: a refresh sent alongside `replace` can
      // reload the old address last and leave the member on "Finishing up".
      // A resumed import is already at its address, where `replace` does nothing.
      const search = new URLSearchParams(window.location.search);
      if (search.get('batch') === batchId) {
        router.refresh();
      } else {
        search.set('batch', batchId!);
        router.replace(`/import?${search}`);
      }
    }

    void loop();
    return () => {
      cancelled = true;
    };
  }, [batchId, isMatching, router]);

  /** The files are read here, so only the films in them are ever sent. */
  async function upload(chosen: File[]) {
    setError(null);
    setAsking(null);
    setOpening(true);
    try {
      const files = await openFiles(chosen);
      const found = readExport(files);
      if (found.unnamedLists.length) setAsking({ files, lists: found.unnamedLists });
      else send(found, files);
    } catch (cause) {
      setError(cause instanceof ImportFileError ? cause.message : 'Those files could not be read. Try again.');
    } finally {
      setOpening(false);
    }
  }

  function answer(meaning: ListMeaning) {
    if (!asking) return;
    send(readExport(asking.files, meaning), asking.files);
  }

  function send(found: ImportReading, files: ImportFile[]) {
    const input = {
      source: found.source,
      fileNames: files.slice(0, 500).map((file) => file.name.slice(-300)),
      rows: found.rows,
    };
    if (new Blob([JSON.stringify(input)]).size > MAX_UPLOAD) {
      setError('That export is unusually large. Import a few of its files at a time.');
      return;
    }
    startTransition(async () => {
      const result = await startImportAction(input);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setAsking(null);
      setReading(found);
      setBatch({ id: result.data.batchId, status: 'matching', counts: {}, totals: {}, visibility: null, rows: [] });
      setRemaining(result.data.staged);
      setTotal(result.data.staged);
    });
  }

  if (summary) {
    return (
      <div className="max-w-xl space-y-6">
        <div>
          <h2 className="text-2xl">Import complete</h2>
          <p className="mt-1.5 text-sm text-muted">Your history is in. Nothing was overwritten.</p>
        </div>
        <dl className="grid grid-cols-2 gap-4 rounded-lg border border-line bg-surface/50 p-4">
          <Stat label="Rows imported" value={summary.imported ?? 0} />
          <Stat label="Diary entries" value={summary.diary ?? 0} />
          <Stat label="Watchlist adds" value={summary.watchlist ?? 0} />
          <Stat label="Lists created" value={summary.lists ?? 0} />
          <Stat label="Needs your review" value={summary.unresolved ?? 0} />
          <Stat label="Failed" value={summary.failed ?? 0} />
        </dl>
        {(summary.unresolved ?? 0) > 0 ? (
          <p className="text-sm text-muted">
            {pluralize(summary.unresolved ?? 0, 'row')} could not be matched confidently. They are
            still here — nothing was discarded — and you can resolve them by re-running the import.
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button asChild variant="primary">
            <Link href={returnTo ?? '/'}>{returnTo ? 'Continue setup' : 'Go to your feed'}</Link>
          </Button>
          <Button variant="outline" onClick={() => { setSummary(null); setBatch(null); setPicked(null); setReading(null); }}>
            Import more
          </Button>
        </div>
      </div>
    );
  }

  if (!batch) {
    return (
      <div className="max-w-xl space-y-6">
        <div>
          <h2 className="text-2xl">Bring your film history</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">
            Choose the export you downloaded from Letterboxd, IMDb, Trakt, Simkl or TV Time. We work
            out which one it is. Only films come across, not series.
          </p>
        </div>

        <FormError>{error}</FormError>

        {asking ? (
          <section className="rounded-lg border border-line bg-surface/50 p-4">
            <h3 className="font-medium">
              {asking.lists.length === 1 ? 'Is this your IMDb watchlist?' : 'Are these your IMDb watchlist?'}
            </h3>
            <p className="mt-1 text-sm text-muted">
              IMDb does not say which list is which:{' '}
              <span className="break-words">{asking.lists.slice(0, 5).join(', ')}</span>
              {asking.lists.length > 5 ? ` and ${asking.lists.length - 5} more` : ''}.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" disabled={pending} onClick={() => answer('watchlist')}>
                Yes, my watchlist
              </Button>
              <Button variant="outline" disabled={pending} onClick={() => answer('list')}>
                No, keep as {asking.lists.length === 1 ? 'a list' : 'lists'}
              </Button>
            </div>
          </section>
        ) : null}

        <button
          type="button"
          disabled={opening || pending}
          onClick={() => fileRef.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            if (event.dataTransfer.files.length && !opening && !pending) void upload([...event.dataTransfer.files]);
          }}
          className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-line px-6 py-12 text-center transition-colors hover:border-ember/40"
        >
          <UploadIcon className="h-6 w-6 text-dim" />
          <span className="font-medium">{opening || pending ? 'Reading files…' : 'Choose your export'}</span>
          <span className="text-xs text-dim">A zip, or the CSV or JSON files inside it</span>
        </button>

        <input
          ref={fileRef}
          type="file"
          accept=".zip,.csv,.json,application/zip,text/csv,application/json"
          multiple
          className="hidden"
          onChange={(event) => {
            if (event.target.files?.length) void upload([...event.target.files]);
            event.target.value = '';
          }}
        />

        <section>
          <h3 className="eyebrow mb-3">Where to find your export</h3>
          <dl className="space-y-2.5 text-sm">
            {HOW_TO_EXPORT.map(([service, steps]) => (
              <div key={service} className="sm:flex sm:gap-3">
                <dt className="shrink-0 font-medium sm:w-24">{service}</dt>
                <dd className="text-muted">{steps}</dd>
              </div>
            ))}
          </dl>
        </section>

        <ul className="space-y-1.5 text-xs text-dim">
          <li>· Your files are read on this device. Only the films in them are sent.</li>
          <li>· Re-running the same import will not duplicate anything.</li>
          <li>· Rewatches keep their own date, rating and review.</li>
          <li>· Anything we cannot match is kept for you to resolve, never dropped.</li>
        </ul>
      </div>
    );
  }

  if (batch.status === 'matching' || matching) {
    return (
      <div className="max-w-xl space-y-4">
        <h2 className="text-2xl">Matching your films…</h2>
        <p className="text-sm text-muted">
          {remaining !== null && remaining > 0
            ? `${pluralize(remaining, 'row')} to go. You can leave this open.`
            : 'Finishing up.'}
        </p>
        <div
          className="h-1 overflow-hidden rounded-full bg-line"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total ?? undefined}
          aria-valuenow={total !== null && remaining !== null ? total - remaining : undefined}
          aria-label="Matching progress"
        >
          {/* A real proportion when we know the total. The pulsing placeholder
              is only for the moment before the first slice reports back — an
              animated bar that never reflects progress reads as a hang. */}
          <div
            className={cn(
              'h-full bg-ember transition-[width] duration-500',
              total === null || remaining === null ? 'w-1/3 animate-pulse' : '',
            )}
            style={
              total !== null && remaining !== null && total > 0
                ? { width: `${Math.round(((total - remaining) / total) * 100)}%` }
                : undefined
            }
          />
        </div>
        <FormError>{error}</FormError>
      </div>
    );
  }

  const ambiguous = batch.rows.filter((r) => r.matchStatus === 'ambiguous');
  const unmatched = batch.rows.filter((r) => r.matchStatus === 'unmatched');
  const matched = batch.rows.filter((r) => r.matchStatus === 'matched');

  return (
    <div className="max-w-2xl space-y-8">
      <div>
        <h2 className="text-2xl">Review before importing</h2>
        <p className="mt-1.5 text-sm text-muted">
          {pluralize(matched.length, 'row')} matched confidently.
          {ambiguous.length ? ` ${ambiguous.length} ${ambiguous.length === 1 ? 'needs' : 'need'} a quick check.` : ''}
          {unmatched.length ? ` ${unmatched.length} could not be found.` : ''}
        </p>
        {reading?.leftOut ? (
          <p className="mt-1.5 text-sm text-muted">
            We left out {pluralize(reading.leftOut, 'series or episode entry', 'series or episode entries')} from{' '}
            {IMPORT_SOURCES[reading.source]}. Reel Talk is for films.
          </p>
        ) : null}
        {reading?.undated ? (
          <p className="mt-1.5 text-sm text-muted">
            {pluralize(reading.undated, 'film')} shared a date with many others, as happens when a back
            catalogue is marked all at once. Those dates stay out of your diary, and the films still
            count as watched.
          </p>
        ) : null}
      </div>

      <FormError>{error}</FormError>

      {ambiguous.length ? (
        <section>
          <h3 className="eyebrow mb-3">Check these matches</h3>
          <ul className="space-y-2">
            {ambiguous.slice(0, 40).map((row) => (
              <ResolveRow key={row.id} row={row} onResolved={() => router.refresh()} />
            ))}
          </ul>
        </section>
      ) : null}

      {unmatched.length ? (
        <section>
          <h3 className="eyebrow mb-3">Not found</h3>
          <ul className="space-y-2">
            {unmatched.slice(0, 40).map((row) => (
              <ResolveRow key={row.id} row={row} onResolved={() => router.refresh()} />
            ))}
          </ul>
          <p className="mt-2 text-xs text-dim">
            These stay in the import and are skipped rather than guessed at.
          </p>
        </section>
      ) : null}

      <section className="border-t border-line pt-6">
        <fieldset className="mb-6" disabled={pending}>
          <legend className="mb-2 text-sm font-medium">Who can see your imported films, ratings and reviews?</legend>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {(Object.keys(VISIBILITY_LABELS) as Visibility[]).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setPicked(option)}
                aria-pressed={visibility === option}
                className={cn(
                  'min-h-11 rounded-md border px-3 py-2 text-left transition-colors',
                  visibility === option ? 'border-ember/40 bg-ember/10' : 'border-line hover:border-line-strong',
                )}
              >
                <span className="block text-sm font-medium">{VISIBILITY_LABELS[option]}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted">{VISIBILITY_HINTS[option]}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-dim">
            Imported lists are always private. Films you already have here keep their setting, unless the file adds a
            rating or like to them. To change films without a date later, import the file again and pick another option.
            Diary entries can be edited one at a time.
          </p>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">
            Ready to import {pluralize(matched.length + ambiguous.length, 'row')}.
          </p>
          <Button
            variant="primary"
            size="lg"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                setError(null);
                // Applied in slices for the same reason matching is: one
                // request for the whole batch outlives the invocation.
                let previous = Infinity;
                for (;;) {
                  const result = await confirmImportAction(batch.id, visibility);
                  if (!result.ok) {
                    setError(result.error);
                    return;
                  }
                  setImportRemaining(result.data.remaining);
                  if (result.data.done) {
                    setImportRemaining(null);
                    setSummary(result.data.summary as unknown as Record<string, number>);
                    toast({ message: 'Import complete', tone: 'success' });
                    return;
                  }
                  if (result.data.remaining >= previous) {
                    setError('The import stopped making progress. Press import again to resume.');
                    return;
                  }
                  previous = result.data.remaining;
                }
              })
            }
          >
            {pending
              ? importRemaining !== null
                ? `Importing… ${pluralize(importRemaining, 'row')} to go`
                : 'Importing…'
              : 'Import my history'}
          </Button>
        </div>
      </section>
    </div>
  );
}

function ResolveRow({ row, onResolved }: { row: Row; onResolved: () => void }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [resolved, setResolved] = useState<string | null>(null);

  function choose(providerId: string | null) {
    startTransition(async () => {
      const result = await resolveImportRowAction(row.id, providerId);
      if (!result.ok) {
        toast({ message: result.error, tone: 'error' });
        return;
      }
      setResolved(providerId ?? 'skipped');
      onResolved();
    });
  }

  return (
    <li className="rounded-lg border border-line p-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-medium">
          {row.rawTitle}
          {row.rawYear ? <span className="ml-1.5 text-xs text-dim tabular">{row.rawYear}</span> : null}
        </p>
        <span className="shrink-0 text-xs uppercase tracking-wide text-dim">{row.kind}</span>
      </div>

      {resolved ? (
        <p className="mt-1.5 text-xs text-jade">
          {resolved === 'skipped' ? 'Skipped' : 'Match updated'}
        </p>
      ) : row.candidates.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {row.candidates.slice(0, 4).map((candidate) => {
            const poster = posterUrl(candidate.posterPath, 'xs');
            return (
              <li key={candidate.providerId}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => choose(candidate.providerId)}
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors',
                    row.matched?.title === candidate.title && row.matched.year === candidate.year
                      ? 'border-ember/40 bg-ember/10'
                      : 'border-line hover:border-line-strong',
                  )}
                >
                  {poster ? (
                    <span className="relative h-9 w-6 shrink-0 overflow-hidden rounded-xs">
                      <Image src={poster} alt="" fill sizes="24px" className="object-cover" />
                    </span>
                  ) : null}
                  <span className="min-w-0">
                    <span className="block truncate">{candidate.title}</span>
                    <span className="text-xs text-dim tabular">{candidate.year}</span>
                  </span>
                </button>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              disabled={pending}
              onClick={() => choose(null)}
              className="rounded-md border border-line px-2.5 py-1.5 text-xs text-dim transition-colors hover:text-rose"
            >
              Skip this
            </button>
          </li>
        </ul>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <p className="text-xs text-dim">
            {row.error ?? 'No candidates found on the film database.'}
          </p>
          <button
            type="button"
            disabled={pending}
            onClick={() => choose(null)}
            className="rounded-md border border-line px-2 py-1 text-xs text-dim hover:text-rose"
          >
            Skip
          </button>
        </div>
      )}
    </li>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-dim">{label}</dt>
      <dd className="font-display text-2xl tabular">{value}</dd>
    </div>
  );
}
