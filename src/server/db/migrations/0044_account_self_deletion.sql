-- Konto selbst löschen (DSGVO Art. 17): Bestätigung per Mailcode, Löschung nach 7 Tagen Frist.
ALTER TABLE users ADD COLUMN deletion_requested_at TEXT;
ALTER TABLE users ADD COLUMN deletion_scheduled_at TEXT;
CREATE INDEX IF NOT EXISTS users_deletion_scheduled_idx ON users (deletion_scheduled_at);

CREATE TABLE IF NOT EXISTS account_deletion_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS account_deletion_challenges_user_idx ON account_deletion_challenges (user_id, created_at);
