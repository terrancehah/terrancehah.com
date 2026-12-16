-- Apply once to an existing database:
--   wrangler d1 execute onecraft --remote --file=onecraft-online/migrations/0001-duels-pair-index.sql
CREATE INDEX IF NOT EXISTS duels_pair ON duels (a_weapon, b_weapon, at);
