import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { StreamingSettingsForm } from '@/components/settings/streaming-settings-form';
import { getCurrentUser } from '@/server/auth/session';
import { getWatchRegions } from '@/server/movies/watch-providers';
import { resolveWatchRegion } from '@/server/services/region';
import { getServicesIn } from '@/server/services/streaming';

export const metadata: Metadata = { title: 'Streaming services' };
export const dynamic = 'force-dynamic';

export default async function StreamingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ country?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=/settings/streaming');
  const [{ country }, regions] = await Promise.all([searchParams, getWatchRegions()]);
  const chosen = regions.find(({ code }) => code === country?.toUpperCase())?.code;
  const region = chosen ?? (await resolveWatchRegion(user.watchRegion));

  return (
    <StreamingSettingsForm
      key={region}
      region={region}
      regions={regions.length ? regions : [{ code: region, name: region }]}
      services={await getServicesIn(region)}
      mine={user.streamingServices}
    />
  );
}
