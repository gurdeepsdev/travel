import Notifications from "../../notifications/notification.repository.js";

// Stable actor/target/action identity survives unlike/re-like and row recreation.
export async function notifySocialOnce(
  client,
  { userId, actorId, type, target, title, body },
) {
  if (userId === actorId) {
    return;
  }
  const key = `social:${type}:${target.id}:${actorId}`;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `${userId}:${key}`,
  ]);
  const { rows } = await client.query(
    `SELECT p.user_id FROM users.profiles p
    JOIN auth.users u ON u.id=p.user_id AND u.status='ACTIVE'
    WHERE p.user_id=$1 AND p.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
      (b.user_id=$1 AND b.blocked_user_id=$2) OR (b.user_id=$2 AND b.blocked_user_id=$1))
    AND NOT EXISTS(SELECT 1 FROM notification.notifications n
      WHERE n.user_id=$1 AND n.actor_id=$2 AND n.type=$3 AND n.target->>'type'=$4 AND n.target->>'id'=$5)`,
    [userId, actorId, type, target.type, target.id],
  );
  if (!rows.length) {
    return;
  }
  await Notifications.createInTransaction(client, {
    userId,
    actorId,
    eventKey: key,
    type,
    target,
    title,
    body,
  });
}

export async function notifyPostAction(client, { postId, actorId, type }) {
  const {
    rows: [post],
  } = await client.query(
    "SELECT user_id FROM explore.posts WHERE id=$1 AND deleted_at IS NULL",
    [postId],
  );
  if (!post) {
    return;
  }
  const copy = {
    POST_REACTION_RECEIVED: [
      "New post reaction",
      "Someone reacted to your post.",
    ],
    POST_REPOST_RECEIVED: ["New repost", "Someone reposted your post."],
    POST_BEEN_THERE_RECEIVED: [
      "New Been There",
      "Someone marked Been There on your post.",
    ],
  }[type];
  await notifySocialOnce(client, {
    userId: post.user_id,
    actorId,
    type,
    target: { type: "POST", id: postId },
    title: copy[0],
    body: copy[1],
  });
}

export async function notifyCommentLike(client, { commentId, actorId }) {
  const {
    rows: [comment],
  } = await client.query(
    `SELECT c.user_id FROM explore.comments c
    JOIN explore.posts p ON p.id=c.post_id AND p.deleted_at IS NULL WHERE c.id=$1`,
    [commentId],
  );
  if (comment) {
    await notifySocialOnce(client, {
      userId: comment.user_id,
      actorId,
      type: "COMMENT_LIKE_RECEIVED",
      target: { type: "COMMENT", id: commentId },
      title: "New comment like",
      body: "Someone liked your comment.",
    });
  }
}

export async function notifyPostTags(client, { postId, actorId, userIds }) {
  for (const userId of [...new Set(userIds)].sort()) {
    const { rows } = await client.query(
      `SELECT p.id FROM explore.posts p WHERE p.id=$1 AND p.deleted_at IS NULL
      AND (p.user_id=$2 OR UPPER(p.visibility)='PUBLIC' OR EXISTS(SELECT 1 FROM users.connections c
        WHERE c.user_low_id=LEAST(p.user_id,$2::uuid) AND c.user_high_id=GREATEST(p.user_id,$2::uuid)))`,
      [postId, userId],
    );
    if (rows.length) {
      await notifySocialOnce(client, {
        userId,
        actorId,
        type: "POST_TAG_RECEIVED",
        target: { type: "POST", id: postId },
        title: "Tagged in a post",
        body: "Someone tagged you in a post.",
      });
    }
  }
}
