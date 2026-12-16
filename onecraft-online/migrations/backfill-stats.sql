-- One-off: recompute every weapon's wins/losses from the duels history (every row in duels is a ranked fight).
-- Ratings are NOT touched. A weapon wins as challenger (a) when winner = 0, as defender (b) when winner = 1.
-- Run (after backing up / exporting): 
--   wrangler d1 execute onecraft --remote --file=onecraft-online/migrations/backfill-stats.sql
-- Preview first with --local, or: wrangler d1 execute onecraft --remote --command "SELECT id, wins, losses FROM weapons"
UPDATE weapons SET
  wins = (SELECT COUNT(*) FROM duels d WHERE (d.a_weapon = weapons.id AND d.winner = 0) OR (d.b_weapon = weapons.id AND d.winner = 1)),
  losses = (SELECT COUNT(*) FROM duels d WHERE (d.a_weapon = weapons.id AND d.winner = 1) OR (d.b_weapon = weapons.id AND d.winner = 0));
