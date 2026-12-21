BEGIN;

CREATE TABLE users (
    id UUID PRIMARY KEY,
    email VARCHAR(254) NOT NULL,
    display_name VARCHAR(60) NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT users_email_nonblank CHECK (btrim(email) <> ''),
    CONSTRAINT users_display_name_nonblank CHECK (btrim(display_name) <> ''),
    CONSTRAINT users_password_hash_nonblank CHECK (btrim(password_hash) <> '')
);

CREATE UNIQUE INDEX users_email_normalized_uq
    ON users (lower(btrim(email)));

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT sessions_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT sessions_token_hash_nonblank CHECK (btrim(token_hash) <> ''),
    CONSTRAINT sessions_expiration_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organizer_id UUID NOT NULL,
    name VARCHAR(150) NOT NULL,
    city VARCHAR(100) NOT NULL,
    state CHAR(2) NOT NULL,
    event_date DATE NOT NULL,
    capacity INTEGER NOT NULL,
    registered INTEGER NOT NULL DEFAULT 0,
    format VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT events_organizer_id_fkey
        FOREIGN KEY (organizer_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT events_name_nonblank CHECK (btrim(name) <> ''),
    CONSTRAINT events_city_nonblank CHECK (btrim(city) <> ''),
    CONSTRAINT events_state_nonblank CHECK (btrim(state) <> ''),
    CONSTRAINT events_capacity_positive CHECK (capacity > 0),
    CONSTRAINT events_registered_nonnegative CHECK (registered >= 0),
    CONSTRAINT events_registered_within_capacity CHECK (registered <= capacity),
    CONSTRAINT events_format_supported CHECK (format IN ('League', 'Tournament', 'Casual'))
);

CREATE TABLE event_registrations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id BIGINT NOT NULL,
    user_id UUID NOT NULL,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED',
    cancelled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT event_registrations_status_supported
        CHECK (status IN ('CONFIRMED', 'WAITLISTED', 'CANCELLED')),
    CONSTRAINT event_registrations_cancellation_timestamp_consistent
        CHECK (
            (status IN ('CONFIRMED', 'WAITLISTED') AND cancelled_at IS NULL)
            OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
        ),
    CONSTRAINT event_registrations_event_id_fkey
        FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE RESTRICT,
    CONSTRAINT event_registrations_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX event_registrations_one_active_per_user_event_uq
    ON event_registrations (event_id, user_id)
    WHERE status IN ('CONFIRMED', 'WAITLISTED');

CREATE INDEX event_registrations_user_history_idx
    ON event_registrations (user_id, registered_at DESC, id DESC);

CREATE INDEX event_registrations_event_user_history_idx
    ON event_registrations (event_id, user_id, registered_at DESC, id DESC);

CREATE INDEX event_registrations_waitlist_fifo_idx
    ON event_registrations (event_id, id)
    WHERE status = 'WAITLISTED';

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

CREATE FUNCTION maintain_event_registration_count()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    registration_event_id BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'CONFIRMED' THEN
            UPDATE events
            SET registered = registered + 1
            WHERE id = NEW.event_id
              AND registered < capacity;

            IF NOT FOUND THEN
                RAISE EXCEPTION USING
                    ERRCODE = 'P0001',
                    MESSAGE = 'event capacity reached',
                    DETAIL = 'EVENT_FULL';
            END IF;
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.status = 'CONFIRMED' THEN
            registration_event_id := OLD.event_id;
        ELSE
            RETURN OLD;
        END IF;
    ELSE
        IF OLD.status = NEW.status THEN
            RETURN NEW;
        ELSIF OLD.status = 'CONFIRMED' AND NEW.status = 'CANCELLED' THEN
            registration_event_id := OLD.event_id;
        ELSIF OLD.status IN ('WAITLISTED', 'CANCELLED') AND NEW.status = 'CONFIRMED' THEN
            UPDATE events
            SET registered = registered + 1
            WHERE id = NEW.event_id
              AND registered < capacity;

            IF NOT FOUND THEN
                RAISE EXCEPTION USING
                    ERRCODE = 'P0001',
                    MESSAGE = 'event capacity reached',
                    DETAIL = 'EVENT_FULL';
            END IF;
            RETURN NEW;
        ELSE
            RETURN NEW;
        END IF;
    END IF;

    UPDATE events
    SET registered = registered - 1
    WHERE id = registration_event_id
      AND registered > 0;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0001',
            MESSAGE = 'registration count is inconsistent',
            DETAIL = 'REGISTRATION_COUNT_INCONSISTENT';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION protect_registration_history()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.event_id IS DISTINCT FROM OLD.event_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.registered_at IS DISTINCT FROM OLD.registered_at THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'registration identity and registration timestamp are immutable',
            CONSTRAINT = 'event_registrations_history_immutable';
    END IF;

    IF OLD.status = 'CANCELLED' AND NEW.status <> 'CANCELLED' THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'a cancelled registration cannot be reactivated',
            CONSTRAINT = 'event_registrations_cancellation_final';
    END IF;

    IF OLD.status = 'CONFIRMED' AND NEW.status = 'WAITLISTED' THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'a confirmed registration cannot become waitlisted',
            CONSTRAINT = 'event_registrations_transition_valid';
    END IF;

    IF NEW.status = 'CANCELLED' AND NEW.cancelled_at IS NULL THEN
        NEW.cancelled_at := clock_timestamp();
    ELSIF NEW.status = 'CONFIRMED' THEN
        NEW.cancelled_at := NULL;
    END IF;

    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END;
$$;

CREATE TRIGGER event_registrations_protect_history
BEFORE UPDATE ON event_registrations
FOR EACH ROW
EXECUTE FUNCTION protect_registration_history();

CREATE TRIGGER event_registrations_maintain_count
AFTER INSERT OR UPDATE OF status OR DELETE ON event_registrations
FOR EACH ROW
EXECUTE FUNCTION maintain_event_registration_count();

CREATE FUNCTION promote_waitlisted_participants(target_event_id BIGINT)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
    event_state events%ROWTYPE;
    next_registration_id BIGINT;
    promoted_count INTEGER := 0;
BEGIN
    SELECT * INTO event_state
    FROM events
    WHERE id = target_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 0;
    END IF;
    IF event_state.event_date < CURRENT_DATE THEN
        RETURN 0;
    END IF;

    WHILE event_state.registered < event_state.capacity LOOP
        SELECT id INTO next_registration_id
        FROM event_registrations
        WHERE event_id = target_event_id
          AND status = 'WAITLISTED'
        ORDER BY id
        LIMIT 1
        FOR UPDATE;

        EXIT WHEN NOT FOUND;

        UPDATE event_registrations
        SET status = 'CONFIRMED'
        WHERE id = next_registration_id;

        promoted_count := promoted_count + 1;
        SELECT * INTO event_state FROM events WHERE id = target_event_id;
    END LOOP;

    RETURN promoted_count;
END;
$$;

CREATE FUNCTION promote_waitlisted_after_capacity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM promote_waitlisted_participants(NEW.id);
    RETURN NEW;
END;
$$;

CREATE TRIGGER events_promote_waitlisted_after_capacity_change
AFTER UPDATE OF capacity, event_date ON events
FOR EACH ROW
WHEN (OLD.capacity IS DISTINCT FROM NEW.capacity OR OLD.event_date IS DISTINCT FROM NEW.event_date)
EXECUTE FUNCTION promote_waitlisted_after_capacity_change();

COMMIT;
