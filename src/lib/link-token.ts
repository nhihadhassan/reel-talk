'use client';

import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function readToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
}

/**
 * The token from an emailed link, '' if it is missing, or null before the page
 * is ready. It sits after the `#`, which browsers never send to a server or log.
 */
export function useLinkToken(): string | null {
  return useSyncExternalStore<string | null>(subscribe, readToken, () => null);
}
