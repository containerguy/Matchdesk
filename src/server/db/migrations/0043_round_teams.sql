-- Teams fair auslosen: Auslosung je Runde, Teamzuordnung, Wunschpartner und Spielstärke je Spiel.

CREATE TABLE round_team_draws (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES game_events(id) ON DELETE CASCADE,
  team_count INTEGER NOT NULL CHECK (team_count BETWEEN 2 AND 16),
  use_skill INTEGER NOT NULL DEFAULT 1,
  drawn_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  drawn_at TEXT NOT NULL
);

CREATE TABLE round_team_members (
  event_id TEXT NOT NULL REFERENCES round_team_draws(event_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_index INTEGER NOT NULL CHECK (team_index BETWEEN 0 AND 15),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE round_team_wishes (
  event_id TEXT NOT NULL REFERENCES game_events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, user_id, partner_user_id),
  CHECK (user_id <> partner_user_id)
);

-- Spielstärke 1–5 je Benutzer und Spiel (normalisierter Titel), gesetzt von Orgas, nur für Orgas sichtbar.
CREATE TABLE player_skills (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_title_norm TEXT NOT NULL,
  skill INTEGER NOT NULL CHECK (skill BETWEEN 1 AND 5),
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, game_title_norm)
);
