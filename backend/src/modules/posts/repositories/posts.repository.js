import Database from "../../../database/database-manager.js";

class PostsRepository {
  /**
   * Returns the post information required to decide
   * whether a viewer may interact with it.
   */
  async findAccessContext({
    postId,
    viewerUserId,
  }) {
    const sql = `
      SELECT
        post.id,
        post.user_id,
        post.visibility,

        EXISTS (
          SELECT 1
          FROM users.blocked_users blocked
          WHERE (
            blocked.user_id = $2
            AND blocked.blocked_user_id =
              post.user_id
          )
          OR (
            blocked.user_id = post.user_id
            AND blocked.blocked_user_id = $2
          )
        ) AS has_block_relationship,

        EXISTS (
          SELECT 1
          FROM users.connections connection
          WHERE connection.user_low_id =
              LEAST($2::uuid, post.user_id)
            AND connection.user_high_id =
              GREATEST($2::uuid, post.user_id)
        ) AS is_connected

      FROM explore.posts post

     WHERE post.id = $1
  AND post.deleted_at IS NULL
LIMIT 1
    `;

    const { rows } = await Database.query(sql, [
      postId,
      viewerUserId,
    ]);

    return rows[0] ?? null;
  }

  async updateVisibilityOwned({
    postId,
    userId,
    visibility,
  }) {
    return Database.transaction(
      async (client) => {
        const { rows } =
          await client.query(
            `
              UPDATE explore.posts
              SET
                visibility = $3,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = $1::uuid
                AND user_id = $2::uuid
                AND deleted_at IS NULL
              RETURNING
                id,
                visibility,
                updated_at
            `,
            [postId, userId, visibility],
          );

        const post = rows[0] ?? null;

        if (!post) {
          return null;
        }

        const assetResult =
          await client.query(
          `
            UPDATE media.assets asset
            SET is_public = EXISTS (
              SELECT 1
              FROM explore.post_assets usage
              INNER JOIN explore.posts used_post
                ON used_post.id = usage.post_id
                AND used_post.deleted_at IS NULL
                AND UPPER(used_post.visibility) =
                  'PUBLIC'
              WHERE usage.asset_id = asset.id
            )
            WHERE asset.id IN (
              SELECT asset_id
              FROM explore.post_assets
              WHERE post_id = $1::uuid
            )
              AND asset.uploaded_by = $2::uuid
              AND asset.deleted_at IS NULL
            RETURNING
              asset.id,
              asset.mime_type,
              asset.processing_status
          `,
          [postId, userId],
        );

        return {
          ...post,
          storage_sync_assets:
            assetResult.rows,
        };
      },
    );
  }

  async softDeleteOwned({
    postId,
    userId,
    client: transactionClient,
  }) {
    const remove = async (client) => {
        const repostResult = await client.query(
          `SELECT repost.shared_post_id
           FROM explore.post_reshare repost
           INNER JOIN explore.posts post ON post.id = repost.post_id
           WHERE repost.post_id = $1::uuid
             AND repost.user_id = $2::uuid
             AND post.user_id = $2::uuid
             AND post.deleted_at IS NULL`,
          [postId, userId],
        );
        const originalPostId = repostResult.rows[0]?.shared_post_id;

        // Match repost set/remove lock ordering before acquiring the post row lock.
        if (originalPostId) {
          await client.query(
            `SELECT pg_advisory_xact_lock(
              hashtextextended($1::text || ':' || $2::text, 0)
            )`,
            [userId, originalPostId],
          );
        }

        const { rows } =
          await client.query(
            `
              UPDATE explore.posts
              SET deleted_at = CURRENT_TIMESTAMP,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $1::uuid
                AND user_id = $2::uuid
                AND deleted_at IS NULL
              RETURNING id, user_id, deleted_at
            `,
            [postId, userId],
          );

        const post = rows[0] ?? null;

        if (!post) {
          return null;
        }

        if (originalPostId) {
          const removed = await client.query(
            `DELETE FROM explore.post_reshare
             WHERE post_id = $1::uuid AND user_id = $2::uuid
               AND shared_post_id = $3::uuid
             RETURNING shared_post_id`,
            [postId, userId, originalPostId],
          );
          if (removed.rows.length > 0) {
            await client.query(
              `UPDATE explore.posts
               SET share_count = GREATEST(COALESCE(share_count, 0) - 1, 0)
               WHERE id = $1::uuid`,
              [originalPostId],
            );
          }
        }

        const assetResult =
          await client.query(
            `
              UPDATE media.assets asset
              SET is_public = EXISTS (
                SELECT 1
                FROM explore.post_assets usage
                INNER JOIN explore.posts used_post
                  ON used_post.id = usage.post_id
                  AND used_post.deleted_at IS NULL
                  AND UPPER(used_post.visibility) =
                    'PUBLIC'
                WHERE usage.asset_id = asset.id
              )
              WHERE asset.id IN (
                SELECT asset_id
                FROM explore.post_assets
                WHERE post_id = $1::uuid
              )
                AND asset.uploaded_by = $2::uuid
                AND asset.deleted_at IS NULL
              RETURNING
                asset.id,
                asset.mime_type,
                asset.processing_status
            `,
            [postId, userId],
          );

        return {
          ...post,
          storage_sync_assets:
            assetResult.rows,
        };
      };
    return transactionClient ? remove(transactionClient) : Database.transaction(remove);
  }
}

export default new PostsRepository();
