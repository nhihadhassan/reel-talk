import 'server-only';

import { and, asc, eq, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';

import { db, type DbOrTx } from '@/server/db';
import {
  activityEvents,
  analyticsEvents,
  blocks,
  clubDiscussionPosts,
  clubDiscussionReactions,
  clubInvites,
  clubJoinRequests,
  clubMemberPermissions,
  clubMembers,
  clubQueueItems,
  clubs,
  comments,
  diaryEntries,
  discussionMentions,
  emailDeliveries,
  favoriteFilms,
  follows,
  importBatches,
  listActivity,
  listCollaborationInvitations,
  listCollaborators,
  listItems,
  listLikes,
  lists,
  mediaAssets,
  movies,
  nominations,
  notifications,
  ownershipCopies,
  personFollows,
  profilePins,
  pushSubscriptions,
  recommendationFeedback,
  reviewLikes,
  savedLists,
  screeningPollResponses,
  selectionRoundReactions,
  selectionRoundReveals,
  sessions,
  shareSnapshots,
  tags,
  tasteCircleMembers,
  userMovieState,
  users,
} from '@/server/db/schema';

/**
 * Erases what a member wrote and collected.
 *
 * The `users` row stays, emptied and renamed "Deleted account", because three
 * things still point at it: past club rounds (picks, votes, vetoes, attendance and
 * scores, without any words), reports, and the moderation log. The privacy
 * page lists exactly these, so change both together.
 */
export async function deleteAccount(userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update').limit(1);
    if (!user || user.deletedAt) return;

    await leaveClubs(tx, userId);
    await correctCounts(tx, userId);
    await eraseClubWords(tx, userId);
    await eraseFilmsAndLists(tx, userId);
    await erasePeopleAndMessages(tx, userId);

    await tx
      .update(users)
      .set({
        deletedAt: new Date(),
        email: `deleted+${userId}@nitrate.invalid`,
        emailVerifiedAt: null,
        username: `deleted_${userId.slice(0, 8)}`,
        displayName: 'Deleted account',
        bio: null,
        location: null,
        websiteUrl: null,
        pronouns: null,
        avatarAssetId: null,
        passwordHash: 'deleted',
        clerkUserId: null,
        profileVisibility: 'private',
        role: 'member',
        timezone: 'UTC',
        watchRegion: null,
        streamingServices: [],
        tasteHighlights: [],
        followerCount: 0,
        followingCount: 0,
        filmCount: 0,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    // After the profile and clubs have let go of their pictures. A picture a
    // remaining club uses as its cover stays with the club.
    const covers = tx
      .select({ id: sql<string>`${clubs.imageAssetId}` })
      .from(clubs)
      .where(sql`${clubs.imageAssetId} is not null`);
    await tx
      .delete(mediaAssets)
      .where(and(eq(mediaAssets.ownerUserId, userId), notInArray(mediaAssets.id, covers)));
  });
}

/** Hands each owned club to its longest-standing admin, or member; closes it if nobody is left. */
async function leaveClubs(tx: DbOrTx, userId: string): Promise<void> {
  const owned = await tx.select({ id: clubs.id }).from(clubs).where(eq(clubs.ownerId, userId));
  for (const { id } of owned) {
    const [next] = await tx
      .select({ userId: clubMembers.userId })
      .from(clubMembers)
      .innerJoin(users, eq(users.id, clubMembers.userId))
      .where(
        and(
          eq(clubMembers.clubId, id),
          eq(clubMembers.status, 'active'),
          ne(clubMembers.userId, userId),
          isNull(users.deletedAt),
          isNull(users.suspendedAt),
        ),
      )
      .orderBy(sql`${clubMembers.role} = 'admin' desc`, asc(clubMembers.joinedAt))
      .limit(1);
    if (next) {
      await tx.update(clubs).set({ ownerId: next.userId }).where(eq(clubs.id, id));
      await tx
        .update(clubMembers)
        .set({ role: 'owner' })
        .where(and(eq(clubMembers.clubId, id), eq(clubMembers.userId, next.userId)));
      continue;
    }
    const [other] = await tx
      .select({ id: clubMembers.id })
      .from(clubMembers)
      .where(and(eq(clubMembers.clubId, id), ne(clubMembers.userId, userId)))
      .limit(1);
    // Somebody who left still has words in there, so only an unshared club goes entirely.
    if (other) {
      await tx
        .update(clubs)
        .set({ deletedAt: sql`coalesce(${clubs.deletedAt}, now())` })
        .where(eq(clubs.id, id));
    } else {
      await tx.delete(activityEvents).where(eq(activityEvents.clubId, id));
      await tx.delete(clubs).where(eq(clubs.id, id));
    }
  }

  const active = await tx
    .update(clubMembers)
    .set({ status: 'left', role: 'member' })
    .where(and(eq(clubMembers.userId, userId), eq(clubMembers.status, 'active')))
    .returning({ clubId: clubMembers.clubId });
  if (active.length) {
    await tx
      .update(clubs)
      .set({ memberCount: sql`greatest(${clubs.memberCount} - 1, 0)` })
      .where(inArray(clubs.id, active.map((row) => row.clubId)));
  }
  await tx.delete(clubMemberPermissions).where(eq(clubMemberPermissions.userId, userId));
}

/** Stored totals on things that outlive the member. Runs before the rows it counts are gone. */
async function correctCounts(tx: DbOrTx, userId: string): Promise<void> {
  await tx.execute(sql`
    update ${movies} m set
      watch_count = greatest(m.watch_count - s.watched::int, 0),
      like_count = greatest(m.like_count - s.liked::int, 0),
      log_count = greatest(m.log_count - s.log_count, 0),
      watchlist_count = greatest(m.watchlist_count - s.in_watchlist::int, 0),
      rating_count = greatest(m.rating_count - (s.rating is not null)::int, 0),
      rating_sum = greatest(m.rating_sum - coalesce(s.rating, 0), 0),
      rating_histogram = case when s.rating is null then m.rating_histogram else
        coalesce(m.rating_histogram, '{}'::jsonb) || jsonb_build_object(s.rating::text,
          greatest(coalesce((m.rating_histogram->>(s.rating::text))::int, 0) - 1, 0)) end
    from ${userMovieState} s where s.movie_id = m.id and s.user_id = ${userId}`);
  await tx.execute(sql`
    update ${diaryEntries} d set like_count = greatest(d.like_count - 1, 0)
    from ${reviewLikes} l where l.diary_entry_id = d.id and l.user_id = ${userId}`);
  await tx.execute(sql`
    update ${lists} t set like_count = greatest(t.like_count - 1, 0)
    from ${listLikes} l where l.list_id = t.id and l.user_id = ${userId}`);
  for (const [table, type] of [[diaryEntries, 'review'], [lists, 'list']] as const) {
    await tx.execute(sql`
      update ${table} t set comment_count = greatest(t.comment_count - c.n, 0)
      from (select subject_id, count(*)::int n from ${comments}
        where user_id = ${userId} and subject_type = ${type} and deleted_at is null group by subject_id) c
      where c.subject_id = t.id`);
  }
  await tx.execute(sql`
    update ${users} u set follower_count = greatest(u.follower_count - 1, 0)
    from ${follows} f where f.following_id = u.id and f.follower_id = ${userId}`);
  await tx.execute(sql`
    update ${users} u set following_count = greatest(u.following_count - 1, 0)
    from ${follows} f where f.follower_id = u.id and f.following_id = ${userId}`);
}

async function eraseClubWords(tx: DbOrTx, userId: string): Promise<void> {
  // The emptied message keeps its place, so other people's replies still make sense.
  await tx
    .update(clubDiscussionPosts)
    .set({
      body: '',
      gifUrl: null,
      deletedAt: sql`coalesce(${clubDiscussionPosts.deletedAt}, now())`,
    })
    .where(eq(clubDiscussionPosts.userId, userId));
  await tx.update(nominations).set({ pitch: null }).where(eq(nominations.nominatedByUserId, userId));
  await tx.update(nominations).set({ pitch: null }).where(eq(nominations.submittedByUserId, userId));
  await tx.delete(clubDiscussionReactions).where(eq(clubDiscussionReactions.userId, userId));
  await tx.delete(discussionMentions).where(eq(discussionMentions.mentionedUserId, userId));
  await tx.delete(selectionRoundReactions).where(eq(selectionRoundReactions.userId, userId));
  await tx.delete(selectionRoundReveals).where(eq(selectionRoundReveals.userId, userId));
  await tx.delete(screeningPollResponses).where(eq(screeningPollResponses.userId, userId));
  await tx.delete(clubQueueItems).where(eq(clubQueueItems.addedByUserId, userId));
  await tx.delete(clubJoinRequests).where(eq(clubJoinRequests.userId, userId));
  await tx
    .delete(clubInvites)
    .where(or(eq(clubInvites.createdByUserId, userId), eq(clubInvites.invitedUserId, userId)));
}

async function eraseFilmsAndLists(tx: DbOrTx, userId: string): Promise<void> {
  const ownEntries = tx.select({ id: diaryEntries.id }).from(diaryEntries).where(eq(diaryEntries.userId, userId));
  const ownLists = tx.select({ id: lists.id }).from(lists).where(eq(lists.userId, userId));
  // Comments point at their subject by id alone, so nothing removes them for us.
  await tx.delete(comments).where(
    or(
      eq(comments.userId, userId),
      and(eq(comments.subjectType, 'review'), inArray(comments.subjectId, ownEntries)),
      and(eq(comments.subjectType, 'list'), inArray(comments.subjectId, ownLists)),
    ),
  );
  // Club events are part of the club's history; they carry no words of the member's.
  await tx
    .delete(activityEvents)
    .where(
      or(
        and(eq(activityEvents.actorId, userId), isNull(activityEvents.clubId)),
        eq(activityEvents.targetUserId, userId),
      ),
    );
  await tx.delete(diaryEntries).where(eq(diaryEntries.userId, userId));
  await tx.delete(userMovieState).where(eq(userMovieState.userId, userId));
  await tx.delete(favoriteFilms).where(eq(favoriteFilms.userId, userId));
  await tx.delete(ownershipCopies).where(eq(ownershipCopies.userId, userId));
  await tx.delete(reviewLikes).where(eq(reviewLikes.userId, userId));
  await tx.delete(tags).where(eq(tags.userId, userId));
  await tx.delete(profilePins).where(eq(profilePins.userId, userId));
  await tx.delete(importBatches).where(eq(importBatches.userId, userId));

  await tx.delete(lists).where(eq(lists.userId, userId));
  // Films they added to somebody else's list stay there, without their note or name.
  await tx.update(listItems).set({ addedByUserId: null, note: null }).where(eq(listItems.addedByUserId, userId));
  await tx.delete(listActivity).where(eq(listActivity.actorUserId, userId));
  await tx.delete(listCollaborators).where(eq(listCollaborators.userId, userId));
  await tx
    .delete(listCollaborationInvitations)
    .where(
      or(
        eq(listCollaborationInvitations.inviterUserId, userId),
        eq(listCollaborationInvitations.inviteeUserId, userId),
      ),
    );
  await tx.delete(savedLists).where(eq(savedLists.userId, userId));
  await tx.delete(listLikes).where(eq(listLikes.userId, userId));
}

async function erasePeopleAndMessages(tx: DbOrTx, userId: string): Promise<void> {
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  await tx.delete(follows).where(or(eq(follows.followerId, userId), eq(follows.followingId, userId)));
  await tx.delete(blocks).where(or(eq(blocks.blockerId, userId), eq(blocks.blockedId, userId)));
  await tx.delete(personFollows).where(eq(personFollows.userId, userId));
  await tx
    .delete(tasteCircleMembers)
    .where(or(eq(tasteCircleMembers.userId, userId), eq(tasteCircleMembers.memberUserId, userId)));
  await tx
    .delete(recommendationFeedback)
    .where(
      or(
        eq(recommendationFeedback.userId, userId),
        and(eq(recommendationFeedback.targetType, 'user'), eq(recommendationFeedback.targetId, userId)),
      ),
    );
  await tx
    .delete(notifications)
    .where(or(eq(notifications.userId, userId), eq(notifications.actorId, userId)));
  await tx.delete(emailDeliveries).where(eq(emailDeliveries.userId, userId));
  await tx
    .delete(shareSnapshots)
    .where(
      or(
        eq(shareSnapshots.ownerUserId, userId),
        eq(shareSnapshots.sourceUserId, userId),
        eq(shareSnapshots.comparedUserId, userId),
      ),
    );
  await tx.update(analyticsEvents).set({ userId: null }).where(eq(analyticsEvents.userId, userId));
}
