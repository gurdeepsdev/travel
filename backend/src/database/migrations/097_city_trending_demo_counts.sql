BEGIN;

-- Empty schema only: synthetic counts must never be seeded in production.
CREATE TABLE IF NOT EXISTS poi.city_trending_demo_counts (
  city_id uuid PRIMARY KEY REFERENCES poi.cities(id) ON DELETE CASCADE,
  demo_been_there_count integer NOT NULL CHECK (demo_been_there_count >= 0),
  environment varchar(10) NOT NULL DEFAULT 'uat' CHECK (environment = 'uat'),
  is_demo boolean NOT NULL DEFAULT true CHECK (is_demo),
  is_active boolean NOT NULL DEFAULT true,
  seed_batch text NOT NULL,
  research_metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_city_trending_demo_rank
  ON poi.city_trending_demo_counts (demo_been_there_count DESC, city_id)
  WHERE is_active;

COMMIT;
