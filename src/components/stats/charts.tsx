import Link from 'next/link';

import { personHref } from '@/lib/links';
import type { Breakdown, ColumnStat, PersonStat } from '@/lib/stats';
import { cn, pluralize } from '@/lib/utils';

export const stars = (halfStars: number) => (halfStars / 2).toFixed(1);

function Heading({ title, note, id }: { title: string; note?: string; id?: string }) {
  return (
    <div className="mb-4">
      <h3 id={id} className="text-lg">{title}</h3>
      {note ? <p className="mt-0.5 text-xs leading-relaxed text-dim">{note}</p> : null}
    </div>
  );
}

/**
 * Columns drawn as a list, so a screen reader hears each value and a keyboard
 * reaches the linked ones. Long runs show only the highest number until a
 * column is pointed at or focused.
 */
export function Columns({
  id,
  title,
  note,
  unit,
  items,
  className,
}: {
  id: string;
  title: string;
  note?: string;
  unit: string;
  items: ColumnStat[];
  className?: string;
}) {
  const max = Math.max(...items.map((item) => item.count), 0);
  if (!max) return null;
  const dense = items.length > 14;
  const highest = items.findIndex((item) => item.count === max);
  return (
    <section aria-labelledby={id} className={cn('min-w-0', className)}>
      <Heading title={title} note={note} id={id} />
      <ol className={cn('flex h-44 items-stretch', dense ? 'gap-0.5' : 'gap-1.5')}>
        {items.map((item, index) => {
          const labelled = !dense || index === 0 || index === items.length - 1 || (index + 1) % 5 === 0;
          const column = (
            <>
              <span className="sr-only">{`${item.name}: ${pluralize(item.count, unit)}`}</span>
              <span aria-hidden className="flex min-h-0 flex-1 flex-col items-center justify-end">
                <span
                  className={cn(
                    'whitespace-nowrap text-xs tabular text-muted',
                    dense && index !== highest && 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
                  )}
                >
                  {item.count || (dense ? 0 : '')}
                </span>
                <span
                  className={cn(
                    'mt-1 w-full max-w-10 shrink-0 rounded-t-xs transition-colors',
                    item.count ? 'bg-ember/70 group-hover:bg-ember group-focus-visible:bg-ember' : 'bg-line',
                  )}
                  style={{ height: item.count ? `${Math.max(3, (item.count / max) * 84)}%` : '2px' }}
                />
              </span>
              <span aria-hidden className="mt-1.5 h-4 whitespace-nowrap text-center text-xs text-dim tabular">
                {labelled ? item.label : ''}
              </span>
            </>
          );
          const shared = 'group flex h-full min-w-0 flex-col rounded-xs';
          return (
            <li key={item.name} className="min-w-0 flex-1" title={`${item.name}: ${pluralize(item.count, unit)}`}>
              {item.href ? (
                <Link href={item.href} className={shared}>{column}</Link>
              ) : (
                <div className={shared}>{column}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A ranked table. The bar repeats the number beside it, so it is decoration. */
export function RankedTable({
  title,
  note,
  unit = 'Films',
  items,
}: {
  title: string;
  note?: string;
  unit?: string;
  items: Array<Breakdown | PersonStat>;
}) {
  if (!items.length) return null;
  const max = Math.max(...items.map((item) => item.count));
  return (
    <div className="min-w-0">
      <Heading title={title} note={note} />
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">{title}</caption>
        <thead className="text-left text-xs text-dim">
          <tr>
            <th scope="col" className="pb-1 font-normal"><span className="sr-only">Name</span></th>
            <th scope="col" className="w-20 pb-1 text-right font-normal">{unit}</th>
            <th scope="col" className="w-16 pb-1 text-right font-normal">Average</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={'providerId' in item ? item.providerId : item.label} className="border-t border-line align-top">
              <th scope="row" className="py-2 pr-3 text-left font-normal">
                {'providerId' in item ? (
                  <Link href={personHref(item)} className="block truncate hover:text-ember">{item.label}</Link>
                ) : (
                  <span className="block truncate">{item.label}</span>
                )}
                <span aria-hidden className="mt-1.5 block h-1 rounded-full bg-ember/70" style={{ width: `${(item.count / max) * 100}%` }} />
              </th>
              <td className="py-2 text-right tabular text-muted">{item.count.toLocaleString('en-CA')}</td>
              <td className="py-2 text-right tabular text-muted">
                {item.average === null ? <><span aria-hidden>–</span><span className="sr-only">Not rated</span></> : `${stars(item.average)}★`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
