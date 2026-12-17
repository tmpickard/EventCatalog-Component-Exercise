ALTER TABLE event_registrations
    ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED',
    ADD COLUMN cancelled_at TIMESTAMPTZ,
    ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE event_registrations
    DROP CONSTRAINT event_registrations_event_id_user_id_key,
    ADD CONSTRAINT event_registrations_status_supported
        CHECK (status IN ('CONFIRMED', 'CANCELLED')),
    ADD CONSTRAINT event_registrations_cancellation_timestamp_consistent
        CHECK (
            (status = 'CONFIRMED' AND cancelled_at IS NULL)
            OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
        );

CREATE UNIQUE INDEX event_registrations_one_confirmed_per_user_event_uq
    ON event_registrations (event_id, user_id)
    WHERE status = 'CONFIRMED';

CREATE INDEX event_registrations_user_history_idx
    ON event_registrations (user_id, registered_at DESC, id DESC);

CREATE INDEX event_registrations_event_user_history_idx
    ON event_registrations (event_id, user_id, registered_at DESC, id DESC);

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
        ELSIF OLD.status = 'CANCELLED' AND NEW.status = 'CONFIRMED' THEN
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

    IF NEW.status = 'CANCELLED' AND NEW.cancelled_at IS NULL THEN
        NEW.cancelled_at := CURRENT_TIMESTAMP;
    ELSIF NEW.status = 'CONFIRMED' THEN
        NEW.cancelled_at := NULL;
    END IF;

    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;

DROP TRIGGER event_registrations_maintain_count ON event_registrations;

CREATE TRIGGER event_registrations_protect_history
BEFORE UPDATE ON event_registrations
FOR EACH ROW
EXECUTE FUNCTION protect_registration_history();

CREATE TRIGGER event_registrations_maintain_count
AFTER INSERT OR UPDATE OF status OR DELETE ON event_registrations
FOR EACH ROW
EXECUTE FUNCTION maintain_event_registration_count();