ALTER TABLE events
    ADD COLUMN lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'REGISTRATION_OPEN',
    ADD COLUMN initial_check_in_finalized_at TIMESTAMPTZ,
    ADD COLUMN replacement_check_in_finalized_at TIMESTAMPTZ,
    ADD CONSTRAINT events_lifecycle_status_supported CHECK (
        lifecycle_status IN (
            'DRAFT', 'REGISTRATION_OPEN', 'REGISTRATION_CLOSED',
            'CHECK_IN_OPEN', 'CHECK_IN_CLOSED', 'IN_PROGRESS',
            'COMPLETED', 'CANCELLED'
        )
    );

UPDATE events SET lifecycle_status = 'REGISTRATION_OPEN';

ALTER TABLE event_registrations
    ADD COLUMN promoted_at TIMESTAMPTZ;

CREATE TABLE registration_attendance (
    registration_id BIGINT PRIMARY KEY,
    attendance_status VARCHAR(20) NOT NULL DEFAULT 'NOT_CHECKED_IN',
    attendance_period VARCHAR(16) NOT NULL DEFAULT 'INITIAL',
    checked_in_at TIMESTAMPTZ,
    checked_in_by UUID,
    check_in_deadline TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT registration_attendance_status_supported CHECK (
        attendance_status IN ('NOT_CHECKED_IN', 'CHECKED_IN', 'NO_SHOW', 'EXCUSED')
    ),
    CONSTRAINT registration_attendance_period_supported CHECK (
        attendance_period IN ('INITIAL', 'REPLACEMENT')
    ),
    CONSTRAINT registration_attendance_check_in_consistent CHECK (
        (attendance_status = 'CHECKED_IN' AND checked_in_at IS NOT NULL AND checked_in_by IS NOT NULL)
        OR (attendance_status <> 'CHECKED_IN' AND checked_in_at IS NULL AND checked_in_by IS NULL)
    ),
    CONSTRAINT registration_attendance_registration_fkey
        FOREIGN KEY (registration_id) REFERENCES event_registrations (id) ON DELETE RESTRICT,
    CONSTRAINT registration_attendance_checked_in_by_fkey
        FOREIGN KEY (checked_in_by) REFERENCES users (id) ON DELETE RESTRICT
);

CREATE INDEX registration_attendance_deadline_idx
    ON registration_attendance (check_in_deadline, attendance_status);

CREATE TABLE event_audit_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id BIGINT NOT NULL,
    registration_id BIGINT,
    entity_type VARCHAR(16) NOT NULL,
    previous_state VARCHAR(24),
    resulting_state VARCHAR(24) NOT NULL,
    actor_id UUID NOT NULL,
    operation_at TIMESTAMPTZ NOT NULL,
    request_id VARCHAR(64),
    CONSTRAINT event_audit_history_entity_type_supported
        CHECK (entity_type IN ('EVENT', 'ATTENDANCE')),
    CONSTRAINT event_audit_history_event_fkey
        FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE RESTRICT,
    CONSTRAINT event_audit_history_registration_fkey
        FOREIGN KEY (registration_id) REFERENCES event_registrations (id) ON DELETE RESTRICT,
    CONSTRAINT event_audit_history_actor_fkey
        FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT event_audit_history_attendance_registration_required
        CHECK (entity_type <> 'ATTENDANCE' OR registration_id IS NOT NULL)
);

CREATE INDEX event_audit_history_event_idx
    ON event_audit_history (event_id, operation_at, id);
CREATE INDEX event_audit_history_registration_idx
    ON event_audit_history (registration_id, operation_at, id)
    WHERE registration_id IS NOT NULL;

CREATE FUNCTION reject_event_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'event audit history is append-only',
        CONSTRAINT = 'event_audit_history_append_only';
END;
$$;

CREATE TRIGGER event_audit_history_append_only
BEFORE UPDATE OR DELETE ON event_audit_history
FOR EACH ROW EXECUTE FUNCTION reject_event_audit_mutation();
CREATE TRIGGER event_audit_history_no_truncate
BEFORE TRUNCATE ON event_audit_history
FOR EACH STATEMENT EXECUTE FUNCTION reject_event_audit_mutation();

CREATE FUNCTION mark_waitlist_promotion()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'WAITLISTED' AND NEW.status = 'CONFIRMED' THEN
        NEW.promoted_at := CASE
            WHEN current_setting('app.replacement_promotion', true) = 'true'
                THEN clock_timestamp()
            ELSE NULL
        END;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION maintain_registration_attendance()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    event_day DATE;
    period_end TIME;
    attendance_period VARCHAR(16);
BEGIN
    IF NEW.status <> 'CONFIRMED' OR
       (TG_OP = 'UPDATE' AND OLD.status = 'CONFIRMED') THEN
        RETURN NEW;
    END IF;
    SELECT event_date INTO event_day FROM events WHERE id = NEW.event_id;
    IF NEW.promoted_at IS NULL THEN
        period_end := TIME '10:00:00';
        attendance_period := 'INITIAL';
    ELSE
        period_end := TIME '10:15:00';
        attendance_period := 'REPLACEMENT';
    END IF;
    INSERT INTO registration_attendance
        (registration_id, attendance_status, attendance_period, check_in_deadline)
    VALUES (
        NEW.id, 'NOT_CHECKED_IN', attendance_period,
        ((event_day + period_end) AT TIME ZONE 'UTC')
    )
    ON CONFLICT (registration_id) DO UPDATE
    SET attendance_status = 'NOT_CHECKED_IN',
        attendance_period = EXCLUDED.attendance_period,
        checked_in_at = NULL,
        checked_in_by = NULL,
        check_in_deadline = EXCLUDED.check_in_deadline,
        updated_at = clock_timestamp();
    RETURN NEW;
END;
$$;

CREATE TRIGGER event_registrations_mark_promotion
BEFORE UPDATE OF status ON event_registrations
FOR EACH ROW EXECUTE FUNCTION mark_waitlist_promotion();

CREATE TRIGGER event_registrations_maintain_attendance
AFTER INSERT OR UPDATE OF status ON event_registrations
FOR EACH ROW EXECUTE FUNCTION maintain_registration_attendance();

CREATE FUNCTION refresh_attendance_deadlines_for_event_date()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE registration_attendance a
    SET check_in_deadline = (
            (NEW.event_date + CASE WHEN r.promoted_at IS NULL
                THEN TIME '10:00:00' ELSE TIME '10:15:00' END) AT TIME ZONE 'UTC'
        ),
        updated_at = clock_timestamp()
    FROM event_registrations r
    WHERE r.event_id = NEW.id
      AND r.id = a.registration_id
      AND r.status = 'CONFIRMED'
      AND a.attendance_status = 'NOT_CHECKED_IN';
    RETURN NEW;
END;
$$;

CREATE TRIGGER events_refresh_attendance_deadlines
AFTER UPDATE OF event_date ON events
FOR EACH ROW
WHEN (OLD.event_date IS DISTINCT FROM NEW.event_date)
EXECUTE FUNCTION refresh_attendance_deadlines_for_event_date();

INSERT INTO registration_attendance
    (registration_id, attendance_status, attendance_period, check_in_deadline)
SELECT r.id,
       'NOT_CHECKED_IN',
       CASE WHEN r.promoted_at IS NULL THEN 'INITIAL' ELSE 'REPLACEMENT' END,
       ((e.event_date + CASE WHEN r.promoted_at IS NULL
          THEN TIME '10:00:00' ELSE TIME '10:15:00' END) AT TIME ZONE 'UTC')
FROM event_registrations r
JOIN events e ON e.id = r.event_id
WHERE r.status = 'CONFIRMED';

CREATE OR REPLACE FUNCTION promote_waitlisted_participants(target_event_id BIGINT)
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

    IF NOT FOUND OR event_state.event_date < CURRENT_DATE
       OR event_state.lifecycle_status <> 'REGISTRATION_OPEN' THEN
        RETURN 0;
    END IF;

    WHILE event_state.registered < event_state.capacity LOOP
        SELECT id INTO next_registration_id
        FROM event_registrations
        WHERE event_id = target_event_id AND status = 'WAITLISTED'
        ORDER BY id
        LIMIT 1
        FOR UPDATE;
        EXIT WHEN NOT FOUND;

        UPDATE event_registrations SET status = 'CONFIRMED'
        WHERE id = next_registration_id;
        promoted_count := promoted_count + 1;
        SELECT * INTO event_state FROM events WHERE id = target_event_id;
    END LOOP;
    RETURN promoted_count;
END;
$$;

CREATE FUNCTION promote_waitlisted_for_replacement(target_event_id BIGINT)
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

    IF NOT FOUND
       OR event_state.lifecycle_status <> 'CHECK_IN_OPEN'
       OR event_state.initial_check_in_finalized_at IS NOT NULL THEN
        RETURN 0;
    END IF;

    PERFORM set_config('app.replacement_promotion', 'true', true);
    WHILE event_state.registered < event_state.capacity LOOP
        SELECT id INTO next_registration_id
        FROM event_registrations
        WHERE event_id = target_event_id AND status = 'WAITLISTED'
        ORDER BY id
        LIMIT 1
        FOR UPDATE;
        EXIT WHEN NOT FOUND;

        UPDATE event_registrations SET status = 'CONFIRMED'
        WHERE id = next_registration_id;
        promoted_count := promoted_count + 1;
        SELECT * INTO event_state FROM events WHERE id = target_event_id;
    END LOOP;
    RETURN promoted_count;
END;
$$;
