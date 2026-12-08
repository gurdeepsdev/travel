-- Apply during a maintenance window: standard index creation can block writes.
-- No content, access functions, roles, messages or memberships are modified.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_search_caption_fts ON explore.posts USING gin(to_tsvector('simple',COALESCE(caption,''))) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_caption_trgm ON explore.posts USING gin(lower(caption) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_username_trgm ON users.profiles USING gin(lower(username) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_display_name_trgm ON users.profiles USING gin(lower(display_name) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_city_name_trgm ON poi.cities USING gin(lower(name) gin_trgm_ops) WHERE is_active IS TRUE;
CREATE INDEX IF NOT EXISTS idx_search_city_official_trgm ON poi.cities USING gin(lower(official_name) gin_trgm_ops) WHERE is_active IS TRUE;
CREATE INDEX IF NOT EXISTS idx_search_country_name_trgm ON poi.countries USING gin(lower(name) gin_trgm_ops) WHERE is_active IS TRUE;
CREATE INDEX IF NOT EXISTS idx_search_place_name_trgm ON poi.places USING gin(lower(name) gin_trgm_ops) WHERE COALESCE(is_closed,false) IS FALSE;
CREATE INDEX IF NOT EXISTS idx_search_group_name_trgm ON groups.groups USING gin(lower(name) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_community_name_trgm ON community.communities USING gin(lower(name) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_search_message_fts ON chat.chat_messages USING gin(to_tsvector('simple',COALESCE(message_content,''))) WHERE deleted_at IS NULL AND message_type<>'SYSTEM';
COMMIT;
