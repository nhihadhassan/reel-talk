import Image from 'next/image';

/** TMDB's own logo file, unchanged, which their terms ask us to show. */
export function TmdbLogo({ className }: { className?: string }) {
  return (
    <a
      href="https://www.themoviedb.org/"
      target="_blank"
      rel="noreferrer noopener"
      className={className ?? 'inline-flex min-h-11 items-center'}
    >
      <Image src="/tmdb-logo.svg" alt="TMDB" width={108} height={14} unoptimized />
    </a>
  );
}
