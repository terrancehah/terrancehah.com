-- OneCraft online ghost duels. Apply with:
--   wrangler d1 execute onecraft --file=schema.sql [--remote]
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  created INTEGER NOT NULL,
  duels_today INTEGER NOT NULL DEFAULT 0,
  champ_updates_today INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS players_key_hash ON players (key_hash);
CREATE UNIQUE INDEX IF NOT EXISTS players_recovery_hash ON players (recovery_hash);

CREATE TABLE IF NOT EXISTS weapons (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  slot INTEGER CHECK (slot BETWEEN 0 AND 2), -- NULL = retired (swapped out or deleted); keeps rating/wins/losses for when it returns
  record TEXT NOT NULL,
  hydrated TEXT, -- fight-ready subset of the hydrated weapon (see fightSubset in worker.js)
  relic TEXT,
  rating REAL NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  traits TEXT NOT NULL DEFAULT '[]',
  retired INTEGER, -- when it left its slot (ms), NULL while a champion
  UNIQUE (player_id, slot)
);
CREATE INDEX IF NOT EXISTS weapons_rating ON weapons (rating);

CREATE TABLE IF NOT EXISTS duels (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  a_weapon TEXT NOT NULL,
  b_weapon TEXT NOT NULL,
  a_player TEXT NOT NULL,
  b_player TEXT NOT NULL,
  a_name TEXT NOT NULL DEFAULT '',
  b_name TEXT NOT NULL DEFAULT '',
  seed INTEGER NOT NULL,
  winner INTEGER NOT NULL CHECK (winner IN (0, 1)),
  a_delta REAL NOT NULL,
  b_delta REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS duels_a_player ON duels (a_player, at);
CREATE INDEX IF NOT EXISTS duels_b_player ON duels (b_player, at);

-- Registrations per client address (hashed) per day, against mass sign-ups.
CREATE TABLE IF NOT EXISTS reg_limits (
  ip_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);

-- Anti-farming lookup (repeat fights of one weapon pair). Also in migrations/0001-duels-pair-index.sql for existing databases.
CREATE INDEX IF NOT EXISTS duels_pair ON duels (a_weapon, b_weapon, at);
