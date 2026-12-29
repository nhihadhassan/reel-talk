'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { pluralize } from '@/lib/utils';
import { fillFilmDetailsAction } from '@/server/actions/stats';

/** Shown to the owner when films arrived, usually by import, without cast or genres. */
export function FillDetails({ missing, canFetch }: { missing: number; canFetch: boolean }) {
  const router = useRouter();
  const [added, setAdded] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const working = added !== null && !problem;

  async function run() {
    setProblem(null);
    let total = 0;
    setAdded(0);
    for (;;) {
      const result = await fillFilmDetailsAction().catch(() => null);
      if (!result?.ok) {
        setProblem(result?.error ?? 'The connection dropped. What was added so far is saved.');
        break;
      }
      const { refreshed, failed } = result.data;
      total += refreshed;
      setAdded(total);
      if (!refreshed) {
        if (failed) setProblem('The film database is not answering. Try again in a few minutes.');
        break;
      }
    }
    router.refresh();
    setAdded(null);
  }

  return (
    <aside className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface/45 p-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-sm font-medium">
          {pluralize(missing, 'film')} {missing === 1 ? 'is' : 'are'} missing genres, length or cast
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted" aria-live="polite">
          {problem ??
            (working
              ? `Added ${Math.min(added, missing)} of ${missing}. Keep this page open.`
              : 'Imported films arrive with only a title and poster. Reel Talk adds the rest a few at a time each day.')}
        </p>
      </div>
      {canFetch ? (
        <Button variant="outline" onClick={run} disabled={working}>
          {working ? 'Adding details…' : problem ? 'Try again' : 'Add them now'}
        </Button>
      ) : null}
    </aside>
  );
}
