-- Agent-initiated connection: the agent sends its measurements to the manager (POST /api/v1/ingest) instead of being
-- polled. Only the SHA-256 hash of the push token is stored; the token itself is shown once.
ALTER TABLE servers ADD COLUMN connection TEXT NOT NULL DEFAULT 'pull' CHECK (connection IN ('pull','push'));
ALTER TABLE servers ADD COLUMN push_token_hash TEXT;
CREATE UNIQUE INDEX servers_push_token ON servers(push_token_hash) WHERE push_token_hash IS NOT NULL;
