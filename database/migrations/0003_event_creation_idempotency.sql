BEGIN;

CREATE TABLE event_creation_idempotency (
    organizer_id UUID NOT NULL,
    idempotency_key VARCHAR(128) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT event_creation_idempotency_pkey PRIMARY KEY (organizer_id, idempotency_key),
    CONSTRAINT event_creation_idempotency_organizer_id_fkey
        FOREIGN KEY (organizer_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT event_creation_idempotency_key_nonblank CHECK (btrim(idempotency_key) <> ''),
    CONSTRAINT event_creation_idempotency_hash_length CHECK (length(request_hash) = 64),
    CONSTRAINT event_creation_idempotency_expiration_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX event_creation_idempotency_expires_at_idx
    ON event_creation_idempotency (expires_at);

COMMIT;
