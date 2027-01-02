import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openDueWeeklyRounds: vi.fn(),
  dispatchScreeningReminders: vi.fn(),
  flushEmailQueue: vi.fn(),
  pruneExpiredSessions: vi.fn(),
  pruneRateLimits: vi.fn(),
  pruneCatalogue: vi.fn(),
  prunePictures: vi.fn(),
  refreshOldFilms: vi.fn(),
  fillLibraryDetails: vi.fn(),
  dispatchDeadlineReminders: vi.fn(),
  flushPushQueue: vi.fn(),
  pruneDevices: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/env', () => ({
  env: { cronSecret: 'test-secret', isProduction: true },
}));
vi.mock('@/server/auth/session', () => ({
  pruneExpiredSessions: mocks.pruneExpiredSessions,
}));
vi.mock('@/server/email/queue', () => ({
  flushEmailQueue: mocks.flushEmailQueue,
}));
vi.mock('@/server/rate-limit', () => ({
  pruneRateLimits: mocks.pruneRateLimits,
}));
vi.mock('@/server/media-cleanup', () => ({ prunePictures: mocks.prunePictures }));
vi.mock('@/server/movies/cleanup', () => ({
  CATALOGUE_LIMITS: { budgetMs: 25_000 },
  pruneCatalogue: mocks.pruneCatalogue,
}));
vi.mock('@/server/movies/refresh', () => ({
  FILM_REFRESH: { budgetMs: 30_000 },
  refreshOldFilms: mocks.refreshOldFilms,
  fillLibraryDetails: mocks.fillLibraryDetails,
}));
vi.mock('@/server/services/clubs', () => ({
  openDueWeeklyRounds: mocks.openDueWeeklyRounds,
  dispatchScreeningReminders: mocks.dispatchScreeningReminders,
}));
vi.mock('@/server/services/deadline-reminders', () => ({
  dispatchDeadlineReminders: mocks.dispatchDeadlineReminders,
}));
vi.mock('@/server/services/push', () => ({
  flushPushQueue: mocks.flushPushQueue,
  pruneDevices: mocks.pruneDevices,
}));

import { GET as eveningReminders } from '../reminders/route';
import { GET } from './route';

describe('weekly picks cron', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openDueWeeklyRounds.mockResolvedValue([{ clubName: 'Velvet Frame' }]);
    mocks.dispatchScreeningReminders.mockResolvedValue({ sent: 2 });
    mocks.flushEmailQueue.mockResolvedValue({ sent: 3 });
    mocks.dispatchDeadlineReminders.mockResolvedValue(4);
    mocks.flushPushQueue.mockResolvedValue({ sent: 5, failed: 0, removed: 0 });
    mocks.pruneExpiredSessions.mockResolvedValue(undefined);
    mocks.pruneRateLimits.mockResolvedValue(undefined);
    mocks.prunePictures.mockResolvedValue(2);
    mocks.pruneCatalogue.mockResolvedValue({ films: 4, trimmed: 6, people: 9, lookups: 1, finished: true });
    mocks.refreshOldFilms.mockResolvedValue({ refreshed: 7, failed: 0, finished: true });
  });

  it('rejects requests without the configured secret', async () => {
    const response = await GET(new Request('https://nitrate.test/api/cron/weekly-picks'));

    expect(response.status).toBe(401);
    expect(mocks.openDueWeeklyRounds).not.toHaveBeenCalled();
    expect(mocks.pruneExpiredSessions).not.toHaveBeenCalled();
    expect(mocks.pruneCatalogue).not.toHaveBeenCalled();
  });

  it('runs the weekly ritual and both housekeeping jobs', async () => {
    const response = await GET(
      new Request('https://nitrate.test/api/cron/weekly-picks', {
        headers: { authorization: 'Bearer test-secret' },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      openedRounds: 1,
      clubs: ['Velvet Frame'],
      reminders: { sent: 2 },
      deadlines: 4,
      push: { sent: 5 },
      email: { sent: 3 },
      housekeeping: true,
      pictures: 2,
      catalogue: { films: 4, trimmed: 6, people: 9, lookups: 1, finished: true },
      refresh: { refreshed: 7, failed: 0, finished: true },
    });
    expect(mocks.flushEmailQueue).toHaveBeenCalledWith(60);
    expect(mocks.pruneExpiredSessions).toHaveBeenCalledOnce();
    expect(mocks.pruneRateLimits).toHaveBeenCalledOnce();
  });
  it('gives cleanup only the time the emails left over', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    mocks.flushEmailQueue.mockImplementation(async () => {
      now.mockReturnValue(40_000);
      return { sent: 60 };
    });

    await GET(
      new Request('https://nitrate.test/api/cron/weekly-picks', {
        headers: { authorization: 'Bearer test-secret' },
      }),
    );

    expect(mocks.pruneCatalogue).toHaveBeenCalledWith({ budgetMs: 5_000 });
    expect(mocks.refreshOldFilms).toHaveBeenCalledWith({ budgetMs: 10_000 });
    now.mockRestore();
  });

  it('still succeeds when cleanups and film refreshes fail', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.prunePictures.mockRejectedValue(new Error('timeout'));
    mocks.pruneCatalogue.mockRejectedValue(new Error('timeout'));
    mocks.refreshOldFilms.mockRejectedValue(new Error('timeout'));

    const response = await GET(
      new Request('https://nitrate.test/api/cron/weekly-picks', {
        headers: { authorization: 'Bearer test-secret' },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, pictures: null, catalogue: null, refresh: null });
    log.mockRestore();
  });

  it('repeats only the reminders in the evening, with the same secret', async () => {
    const url = 'https://nitrate.test/api/cron/reminders';
    expect((await eveningReminders(new Request(url))).status).toBe(401);
    expect(mocks.flushPushQueue).not.toHaveBeenCalled();

    // Film details are a bonus: reminders have gone out whatever happens to them.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fillLibraryDetails.mockRejectedValue(new Error('timeout'));
    const response = await eveningReminders(
      new Request(url, { headers: { authorization: 'Bearer test-secret' } }),
    );
    await expect(response.json()).resolves.toMatchObject({ ok: true, deadlines: 4, push: { sent: 5 }, details: null });
    log.mockRestore();
    expect(mocks.openDueWeeklyRounds).not.toHaveBeenCalled();
    expect(mocks.pruneCatalogue).not.toHaveBeenCalled();
  });
});
