-- Seite „Spiele“: „Ich hätte Lust“ je Spiel (normalisierter Titel) und Event (scope_key '' = ohne Event).
CREATE TABLE IF NOT EXISTS game_interest (
  scope_key TEXT NOT NULL,
  main_event_id TEXT REFERENCES main_events (id) ON DELETE CASCADE,
  title_norm TEXT NOT NULL,
  title TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope_key, title_norm, user_id)
);
CREATE INDEX IF NOT EXISTS game_interest_user_idx ON game_interest (user_id);
CREATE INDEX IF NOT EXISTS game_interest_event_idx ON game_interest (main_event_id);

-- Hinweis an die Orgas, sobald genug Lust da ist: höchstens einmal je Spiel und Event.
CREATE TABLE IF NOT EXISTS game_interest_alerts (
  scope_key TEXT NOT NULL,
  main_event_id TEXT REFERENCES main_events (id) ON DELETE CASCADE,
  title_norm TEXT NOT NULL,
  notified_at TEXT NOT NULL,
  PRIMARY KEY (scope_key, title_norm)
);
