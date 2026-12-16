-- 3.1: agents installed from the manager's download register themselves with a one-time enrollment token.
-- Only the SHA-256 of the token is stored. claimed_at is set while a registration pairs (NULL = free);
-- the row is deleted once the server is paired, expired rows are removed on the next access.
CREATE TABLE agent_enrollments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  os TEXT NOT NULL CHECK (os IN ('linux', 'windows')),
  token_hash BLOB NOT NULL UNIQUE,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER
);
