import 'server-only';

import { and, eq, inArray, ne } from 'drizzle-orm';
import { cache } from 'react';

import { db } from '@/server/db';
import { moderationActions, reports, type User } from '@/server/db/schema';
import { isStaff, resolveProfileAccess, type ProfileAccess, type Viewer } from '@/server/privacy';

type ReportedType = 'review' | 'list' | 'user';

/**
 * The only way staff see something its owner keeps private: another member has
 * reported that exact item and the report is still being dealt with. Every use
 * is written to the audit log. Call it only once normal access was refused.
 */
export async function openReportedItem(
  viewer: Viewer,
  subjectType: ReportedType,
  subjectId: string,
): Promise<boolean> {
  if (!viewer || !isStaff(viewer)) return false;
  return openOnce(viewer.id, subjectType, subjectId);
}

/** Once per request: a page and its layout both ask. */
const openOnce = cache(
  async (staffId: string, subjectType: ReportedType, subjectId: string): Promise<boolean> => {
    const [report] = await db
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          eq(reports.subjectType, subjectType),
          eq(reports.subjectId, subjectId),
          inArray(reports.status, ['open', 'reviewing']),
          // Staff cannot file a report themselves to get in.
          ne(reports.reporterId, staffId),
        ),
      )
      .limit(1);
    if (!report) return false;

    await db.insert(moderationActions).values({
      actorUserId: staffId,
      action: 'view_reported',
      subjectType,
      subjectId,
      reportId: report.id,
    });
    return true;
  },
);

/** Profile pages: the normal rule, plus what staff need to look after accounts. */
export async function resolveProfilePageAccess(
  profile: User,
  viewer: Viewer,
): Promise<ProfileAccess> {
  const access = await resolveProfileAccess(profile, viewer);
  if (access.canView || !isStaff(viewer)) return access;

  // A suspension or a block does not make a public profile private.
  const publicProfile =
    profile.profileVisibility === 'public' &&
    (access.reason === 'suspended' || access.reason === 'blocked');
  return publicProfile || (await openReportedItem(viewer, 'user', profile.id))
    ? { ...access, canView: true, reason: 'ok' }
    : access;
}
