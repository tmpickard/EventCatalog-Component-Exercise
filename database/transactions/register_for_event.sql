CREATE OR REPLACE FUNCTION register_for_event(
    p_event_id BIGINT,
    p_user_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    event_registered INTEGER;
    event_capacity INTEGER;
    event_date DATE;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM users WHERE id = p_user_id
    ) THEN
        RETURN 'user_not_found';
    END IF;

    SELECT registered, capacity, events.event_date
    INTO event_registered, event_capacity, event_date
    FROM events
    WHERE id = p_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'event_not_found';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM event_registrations
        WHERE event_id = p_event_id
          AND user_id = p_user_id
          AND status = 'CONFIRMED'
    ) THEN
        RETURN 'already_registered';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM event_registrations
        WHERE event_id = p_event_id
          AND user_id = p_user_id
          AND status = 'WAITLISTED'
    ) THEN
        RETURN 'already_waitlisted';
    END IF;

    IF event_date < CURRENT_DATE THEN
        RETURN 'registration_closed';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM event_registrations
        WHERE event_id = p_event_id
          AND status = 'WAITLISTED'
    ) THEN
        RETURN 'waitlist_priority';
    END IF;

    IF event_registered >= event_capacity THEN
        RETURN 'event_full';
    END IF;

    INSERT INTO event_registrations (event_id, user_id)
    VALUES (p_event_id, p_user_id);

    RETURN 'registered';
END;
$$;

-- Call within the caller's transaction and commit only after receiving
-- 'registered'. All other return values are non-mutating business outcomes.
-- The trigger in schema.sql updates events.registered in the same transaction.
-- Reapply this function after migration 0005 to include waitlist priority.
