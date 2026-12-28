'use client';

import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Field, FormError, inputClass } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { logoUrl } from '@/lib/images';
import type { StreamingService } from '@/lib/streaming';
import { cn } from '@/lib/utils';
import { saveStreamingServicesAction } from '@/server/actions/streaming';

const SHOWN_FIRST = 16;

export function StreamingSettingsForm({
  region,
  regions,
  services,
  mine,
}: {
  region: string;
  regions: { code: string; name: string }[];
  services: StreamingService[];
  mine: string[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [chosen, setChosen] = useState(() => new Set(mine));
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const wanted = search.trim().toLowerCase();
  const visible = services.filter(({ key, name }, index) =>
    wanted ? name.toLowerCase().includes(wanted) : showAll || index < SHOWN_FIRST || mine.includes(key),
  );

  function toggle(key: string) {
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <form
      className="max-w-xl space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await saveStreamingServicesAction({ region, services: [...chosen] });
          if (!result.ok) return setError(result.error);
          toast({ message: 'Streaming services saved', tone: 'success' });
          router.refresh();
        });
      }}
    >
      <header>
        <h2 className="text-2xl">Streaming services</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          Tick what you can watch on. Your clubs see how many members can stream a film, not your list
          of services.
        </p>
      </header>

      <Field label="Country" htmlFor="streaming-country" hint="Each country has its own services and films.">
        <select
          id="streaming-country"
          value={region}
          disabled={pending}
          onChange={(event) => {
            const country = event.target.value;
            startTransition(() => router.replace(`/settings/streaming?country=${country}`, { scroll: false }));
          }}
          className={inputClass}
        >
          {regions.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </Field>

      {services.length ? (
        <fieldset className="space-y-3">
          <legend className="mb-3 text-sm font-medium">Services you have</legend>
          {services.length > SHOWN_FIRST ? (
            <input
              type="search"
              aria-label="Find a service"
              placeholder="Find a service"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                // Enter here means "find", not "save".
                if (event.key === 'Enter') event.preventDefault();
              }}
              className={inputClass}
            />
          ) : null}
          <ul className="grid gap-2 sm:grid-cols-2">
            {visible.map(({ key, name, logoPath }) => {
              const logo = logoUrl(logoPath);
              return (
                <li key={key}>
                  <label
                    className={cn(
                      'flex min-h-14 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm transition-colors',
                      chosen.has(key) ? 'border-ember/60 bg-ember/10' : 'border-line hover:border-line-strong',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.has(key)}
                      onChange={() => toggle(key)}
                      className="h-5 w-5 shrink-0 accent-[var(--ember)]"
                    />
                    {logo ? <Image src={logo} alt="" width={32} height={32} className="rounded-sm" unoptimized /> : null}
                    <span className="min-w-0 break-words">{name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {!visible.length ? <p className="text-sm text-muted">No service has that name here.</p> : null}
          {!wanted && !showAll && visible.length < services.length ? (
            <Button type="button" variant="ghost" onClick={() => setShowAll(true)}>
              Show all {services.length}
            </Button>
          ) : null}
        </fieldset>
      ) : (
        <p className="rounded-md border border-line p-4 text-sm text-muted">
          The list of services could not be loaded. Try again in a moment.
        </p>
      )}

      <FormError>{error}</FormError>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-dim">Streaming data from JustWatch, via TMDB.</p>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save services'}
        </Button>
      </div>
    </form>
  );
}
