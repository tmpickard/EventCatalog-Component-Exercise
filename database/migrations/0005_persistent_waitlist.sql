ALTER TABLE event_registrations
    ALTER COLUMN registered_at SET DEFAULT clock_timestamp();

ALTER TABLE event_registrations
    DROP CONSTRAINT event_registrations_status_supported,
    DROP CONSTRAINT event_registrations_cancellation_timestamp_consistent,
    ADD CONSTRAINT event_registrations_status_supported
        CHECK (status IN ('CONFIRMED', 'WAITLISTED', 'CANCELLED')),
    ADD CONSTRAINT event_registrations_cancellation_timestamp_consistent
        CHECK (
            (status IN ('CONFIRMED', 'WAITLISTED') AND cancelled_at IS NULL)
            OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
        );

DROP INDEX IF EXISTS event_registrations_one_confirmed_per_user_event_uq;
CREATE UNIQUE INDEX event_registrations_one_active_per_user_event_uq
    ON event_registrations (event_id, user_id)
    WHERE status IN ('CONFIRMED', 'WAITLISTED');

CREATE INDEX event_registrations_waitlist_fifo_idx
    ON event_registrations (event_id, id)
    WHERE status = 'WAITLISTED';

CREATE OR REPLACE FUNCTION maintain_event_registration_count()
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
                RAISE EXCEPTION USING ERRCODE = 'P0001',
                    MESSAGE = 'event capacity reached', DETAIL = 'EVENT_FULL';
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
                RAISE EXCEPTION USING ERRCODE = 'P0001',
                    MESSAGE = 'event capacity reached', DETAIL = 'EVENT_FULL';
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
        RAISE EXCEPTION USING ERRCODE = 'P0001',
            MESSAGE = 'registration count is inconsistent',
            DETAIL = 'REGISTRATION_COUNT_INCONSISTENT';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION protect_registration_history()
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
    ELSIF NEW.status IN ('CONFIRMED', 'WAITLISTED') THEN
        NEW.cancelled_at := NULL;
    END IF;

    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END;
$$;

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

