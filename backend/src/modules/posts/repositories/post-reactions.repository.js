import Database from "../../../database/database-manager.js";
import Notifications from "../../notifications/notification.repository.js";

class PostReactionsRepository {
  /**
   * Finds the minimum post information needed for authorization.
   */


  /**
   * Creates the user's reaction or replaces their existing reaction.
   *
   * The unique constraint on (post_id, user_id) makes this operation
   * safe under retries and concurrent requests.
   */
  async upsertReaction({
    postId,
    userId,
    reactionType,
  }) {
    const sql = `
      INSERT INTO explore.post_likes (
        post_id,
        user_id,
        reaction_type
      )
      VALUES ($1, $2, $3)

      ON CONFLICT (post_id, user_id)
      DO UPDATE SET
        reaction_type = EXCLUDED.reaction_type,
        updated_at = CURRENT_TIMESTAMP

      RETURNING
        id,
        post_id,
        user_id,
        reaction_type,
        created_at,
        updated_at
    `;

    const { rows } = await Database.query(sql, [
      postId,
      userId,
      reactionType,
    ]);

    return rows[0];
  }

/**
   * Creates or replaces the viewer reaction and
   * calculates the resulting summary atomically.
   *
   * The current viewer's previous row is excluded
   * from the summary source and replaced with the
   * row returned by the upsert.
   */
  async upsertReactionWithSummary({
    postId,
    userId,
    reactionType,
  }) {
    const sql = `
      WITH upserted_reaction
        AS MATERIALIZED (
        INSERT INTO explore.post_likes (
          post_id,
          user_id,
          reaction_type
        )
        VALUES (
          $1::uuid,
          $2::uuid,
          $3::varchar
        )

        ON CONFLICT (
          post_id,
          user_id
        )
        DO UPDATE SET
          reaction_type =
            EXCLUDED.reaction_type,

          updated_at =
            CURRENT_TIMESTAMP

        RETURNING
          id,
          post_id,
          user_id,
          reaction_type,
          created_at,
          updated_at,
          -- Distinguish insertion from ON CONFLICT updates, including concurrent retries.
          (xmax = 0) AS reaction_created
      ),

      summary_source AS (
        SELECT
          existing_reaction
            .reaction_type

        FROM explore.post_likes
          AS existing_reaction

        WHERE existing_reaction.post_id =
            $1::uuid

          AND existing_reaction.user_id <>
            $2::uuid

        UNION ALL

        SELECT
          upserted_reaction
            .reaction_type

        FROM upserted_reaction
      ),

      reaction_summary AS (
        SELECT
          summary_source.reaction_type,

          COUNT(*)::bigint
            AS reaction_count

        FROM summary_source

        GROUP BY
          summary_source.reaction_type
      )

      SELECT
        upserted_reaction.id,
        upserted_reaction.post_id,
        upserted_reaction.user_id,
        upserted_reaction.reaction_type,
        upserted_reaction.created_at,
        upserted_reaction.updated_at,
        upserted_reaction.reaction_created,

        reaction_summary.reaction_type
          AS summary_reaction_type,

        reaction_summary.reaction_count
          AS summary_reaction_count

      FROM upserted_reaction

      CROSS JOIN reaction_summary

      ORDER BY
        reaction_summary.reaction_type
          ASC
    `;

    return Database.transaction(async client => {
    const {
      rows,
    } = await client.query(
      sql,
      [
        postId,
        userId,
        reactionType,
      ],
    );

    if (
      rows.length === 0
    ) {
      return null;
    }

    const firstRow =
      rows[0];

    if (firstRow.reaction_created) {
      const { rows: [post] } = await client.query(`
        SELECT p.user_id FROM explore.posts p
        JOIN users.profiles profile ON profile.user_id=p.user_id AND profile.deleted_at IS NULL
        WHERE p.id=$1 AND p.deleted_at IS NULL AND p.user_id<>$2
        AND NOT EXISTS (SELECT 1 FROM users.blocked_users b WHERE
          (b.user_id=p.user_id AND b.blocked_user_id=$2) OR
          (b.user_id=$2 AND b.blocked_user_id=p.user_id))
      `, [postId, userId]);
      if (post) await Notifications.createInTransaction(client, {
        userId: post.user_id,
        actorId: userId,
        eventKey: `post-reaction:${firstRow.id}:received`,
        type: 'POST_REACTION_RECEIVED',
        title: 'New post reaction',
        body: 'Someone reacted to your post.',
        target: { type: 'POST', id: postId },
      });
    }

    return {
      reaction: {
        id:
          firstRow.id,

        post_id:
          firstRow.post_id,

        user_id:
          firstRow.user_id,

        reaction_type:
          firstRow.reaction_type,

        created_at:
          firstRow.created_at,

        updated_at:
          firstRow.updated_at,
      },

      summaryRows:
        rows.map(
          (row) => ({
            reaction_type:
              row.summary_reaction_type,

            reaction_count:
              row.summary_reaction_count,
          }),
        ),
    };
    });
  }


  /**
   * Removes only the authenticated user's reaction.
   *
   * Returning null when no row exists makes deletion idempotent.
   */
  async deleteReaction({
    postId,
    userId,
  }) {
    const sql = `
      DELETE FROM explore.post_likes
      WHERE post_id = $1
        AND user_id = $2

      RETURNING
        id,
        post_id,
        user_id,
        reaction_type,
        created_at,
        updated_at
    `;

    const { rows } = await Database.query(sql, [
      postId,
      userId,
    ]);

    return rows[0] ?? null;
  }

  /**
   * Returns the viewer's current reaction for a post.
   */
  async findUserReaction({
    postId,
    userId,
  }) {
    const sql = `
      SELECT
        id,
        post_id,
        user_id,
        reaction_type,
        created_at,
        updated_at
      FROM explore.post_likes
      WHERE post_id = $1
        AND user_id = $2
      LIMIT 1
    `;

    const { rows } = await Database.query(sql, [
      postId,
      userId,
    ]);

    return rows[0] ?? null;
  }

  /**
   * Returns reaction totals grouped by type.
   */
  async getReactionSummary(postId) {
    const sql = `
      SELECT
        reaction_type,
        COUNT(*)::bigint AS reaction_count
      FROM explore.post_likes
      WHERE post_id = $1
      GROUP BY reaction_type
      ORDER BY reaction_type ASC
    `;

    const { rows } = await Database.query(sql, [
      postId,
    ]);

    return rows;
  }

  async listByPost({
  postId,
  viewerUserId = null,
  reactionType = null,
  limit = 20,
  cursor = null,
}) {
  const safeLimit = Math.min(
    Math.max(Number(limit) || 20, 1),
    50,
  );

  const params = [
    postId,
    reactionType,
    viewerUserId,
  ];

  let cursorCondition = "";

  if (cursor) {
    params.push(cursor.createdAt);
    params.push(cursor.id);

    cursorCondition = `
      AND (
        post_like.created_at,
        post_like.id
      ) < (
        $4::timestamp,
        $5::uuid
      )
    `;
  }

  params.push(safeLimit + 1);

  const limitParameterIndex =
    params.length;

  const sql = `
    SELECT
      post_like.id,
      post_like.post_id,
      post_like.user_id,
      post_like.reaction_type,
    post_like.created_at,
post_like.updated_at,

post_like.created_at::text
  AS cursor_created_at,

      profile.username,
      profile.display_name,
      profile.is_verified,
      profile.is_private,

      profile_photo.id
        AS profile_photo_id,
      profile_photo.storage_provider
        AS profile_photo_storage_provider,
      profile_photo.bucket
        AS profile_photo_bucket,
      profile_photo.storage_key
        AS profile_photo_storage_key,
      profile_photo.mime_type
        AS profile_photo_mime_type,

      (
        $3::uuid IS NOT NULL
        AND post_like.user_id = $3::uuid
      ) AS viewer_is_self,

      CASE
        WHEN $3::uuid IS NULL
        THEN 'NONE'
        WHEN post_like.user_id = $3::uuid
        THEN 'SELF'
        WHEN viewer_connection.id IS NOT NULL
        THEN 'CONNECTED'
        WHEN viewer_request.sender_user_id =
          $3::uuid
        THEN 'OUTGOING_PENDING'
        WHEN viewer_request.receiver_user_id =
          $3::uuid
        THEN 'INCOMING_PENDING'
        ELSE 'NONE'
      END AS relationship_status,

      viewer_connection.id
        AS relationship_connection_id,

      viewer_request.id
        AS relationship_request_id

    FROM explore.post_likes post_like

  INNER JOIN auth.users reaction_user
  ON reaction_user.id =
    post_like.user_id

    LEFT JOIN users.profiles profile
      ON profile.user_id =
        post_like.user_id
      AND profile.deleted_at IS NULL

    LEFT JOIN media.assets profile_photo
      ON profile_photo.id =
        profile.profile_photo_asset_id
      AND profile_photo.deleted_at IS NULL

    LEFT JOIN LATERAL (
      SELECT connection.id
      FROM users.connections connection
      WHERE $3::uuid IS NOT NULL
        AND connection.user_low_id =
          LEAST($3::uuid, post_like.user_id)
        AND connection.user_high_id =
          GREATEST($3::uuid, post_like.user_id)
      LIMIT 1
    ) viewer_connection
      ON TRUE

    LEFT JOIN LATERAL (
      SELECT
        request.id,
        request.sender_user_id,
        request.receiver_user_id
      FROM users.connection_requests request
      WHERE $3::uuid IS NOT NULL
        AND request.status = 'PENDING'
        AND LEAST(
          request.sender_user_id,
          request.receiver_user_id
        ) = LEAST(
          $3::uuid,
          post_like.user_id
        )
        AND GREATEST(
          request.sender_user_id,
          request.receiver_user_id
        ) = GREATEST(
          $3::uuid,
          post_like.user_id
        )
      ORDER BY
        request.created_at DESC,
        request.id DESC
      LIMIT 1
    ) viewer_request
      ON TRUE

    WHERE post_like.post_id = $1::uuid

      AND (
        $2::varchar IS NULL
        OR post_like.reaction_type =
          $2::varchar
      )

      AND (
        $3::uuid IS NULL
        OR post_like.user_id = $3::uuid
        OR NOT EXISTS (
          SELECT 1
          FROM users.blocked_users blocked
          WHERE (
            blocked.user_id = $3::uuid
            AND blocked.blocked_user_id =
              post_like.user_id
          )
          OR (
            blocked.user_id =
              post_like.user_id
            AND blocked.blocked_user_id =
              $3::uuid
          )
        )
      )

      ${cursorCondition}

    ORDER BY
      post_like.created_at DESC,
      post_like.id DESC

    LIMIT $${limitParameterIndex}
  `;

  const { rows } = await Database.query(
    sql,
    params,
  );

  const hasMore =
    rows.length > safeLimit;

  const paginatedRows = hasMore
    ? rows.slice(0, safeLimit)
    : rows;

  const lastRow =
    paginatedRows.at(-1) ?? null;

  return {
    rows: paginatedRows,
    hasMore,
    lastRow,
  };
}
}




export default new PostReactionsRepository();
