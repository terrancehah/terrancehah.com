-- Soft retire: weapons leaving a slot keep rating/wins/losses (slot NULL, retired = time).
-- Apply once to an existing database:
--   wrangler d1 execute onecraft --remote --file=migrations/0002-retire-weapons.sql
CREATE TABLE weapons_new (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  slot INTEGER CHECK (slot BETWEEN 0 AND 2),
  record TEXT NOT NULL,
  hydrated TEXT,
  relic TEXT,
  rating REAL NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  traits TEXT NOT NULL DEFAULT '[]',
  retired INTEGER,
  UNIQUE (player_id, slot)
);
INSERT INTO weapons_new (id, player_id, slot, record, hydrated, relic, rating, wins, losses, created, updated, traits)
  SELECT id, player_id, slot, record, hydrated, relic, rating, wins, losses, created, updated, traits FROM weapons;
DROP TABLE weapons;
ALTER TABLE weapons_new RENAME TO weapons;
CREATE INDEX IF NOT EXISTS weapons_rating ON weapons (rating);
