import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import useMyRegistrations from '../hooks/useMyRegistrations';
import SupportReference from '../components/SupportReference';
import { getMyAttendance } from '../api/attendanceApi';
import type { PersonalAttendance } from '../api/attendanceApi';
import { ApiError } from '../api/apiClient';

function AttendanceInformation({ eventId }: { eventId: number }) {
  const [attendance, setAttendance] = useState<PersonalAttendance | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getMyAttendance(eventId, controller.signal).then(
      setAttendance,
      (reason: unknown) => {
        if (controller.signal.aborted ||
            (reason instanceof ApiError && reason.kind === 'cancelled')) return;
        setError(true);
      },
    );
    return () => controller.abort();
  }, [eventId]);

  if (error) return <p>Attendance information is temporarily unavailable.</p>;
  if (attendance === null) return <p role="status">Loading attendance status...</p>;

  const statusText = attendance.attendanceStatus === 'CHECKED_IN'
    ? `Attendance verified${attendance.checkedInAt ? ` at ${new Date(attendance.checkedInAt).toLocaleString()}` : ''}.`
    : attendance.attendanceStatus === 'NO_SHOW'
      ? 'The applicable check-in deadline was missed; the position was forfeited.'
      : attendance.attendanceStatus === 'EXCUSED'
        ? 'Absence excused by the organizer.'
        : attendance.registrationStatus === 'CONFIRMED'
          ? 'Registration is confirmed, but attendance has not yet been verified.'
          : attendance.registrationStatus === 'WAITLISTED'
            ? 'You are waitlisted and are not currently eligible to check in.'
            : 'This registration is no longer active.';

  return (
    <div>
      <dt>Attendance</dt>
      <dd>
        <p>{statusText}</p>
        {attendance.registrationStatus === 'CONFIRMED' &&
          attendance.attendanceStatus === 'NOT_CHECKED_IN' &&
          attendance.checkInDeadline !== '' && (
            <p>
              {attendance.attendancePeriod === 'REPLACEMENT'
                ? 'Replacement check-in deadline'
                : 'Check-in deadline'}:{' '}
              {new Date(attendance.checkInDeadline).toLocaleString()}
            </p>
          )}
      </dd>
    </div>
  );
}

export default function ParticipantRegistrations() {
  const request = useMyRegistrations();

  if (request.status === 'loading') {
    return (
      <section aria-busy="true">
        <h1 tabIndex={-1}>My registrations</h1>
        <p role="status">Loading your event registrations…</p>
      </section>
    );
  }
  if (request.status === 'error') {
    return (
      <section className="request-state" role="alert">
        <h1 tabIndex={-1}>Unable to load registrations</h1>
        <p>{request.error.message}</p>
        <SupportReference requestId={request.error.requestId} />
        <button type="button" onClick={request.refresh}>Retry loading registrations</button>
      </section>
    );
  }

  const latestRegistrationIds = new Map<number, number>();
  for (const registration of request.registrations) {
    const currentId = latestRegistrationIds.get(registration.eventId) ?? 0;
    if (registration.id > currentId) {
      latestRegistrationIds.set(registration.eventId, registration.id);
    }
  }

  return (
    <section className="participant-registrations">
      <h1 tabIndex={-1}>My registrations</h1>
      {request.refreshing && <p role="status">Refreshing your registrations…</p>}
      {request.refreshError && (
        <div role="alert">
          <p>Your registrations could not be refreshed.</p>
          <SupportReference requestId={request.refreshError.requestId} />
          <button type="button" onClick={request.refresh}>Retry refresh</button>
        </div>
      )}
      {request.registrations.length === 0 ? (
        <p>You have no event registrations yet.</p>
      ) : (
        <ul className="participant-registration-list">
          {request.registrations.map((registration) => (
            <li key={registration.id} className="participant-registration">
              <h2>
                <Link to={`/events/${registration.eventId}`}>{registration.eventName}</Link>
              </h2>
              <dl>
                <div><dt>Event date</dt><dd>{registration.eventDate}</dd></div>
                <div><dt>Event format</dt><dd>{registration.eventFormat}</dd></div>
                <div>
                  <dt>Registration status</dt>
                  <dd>
                    {registration.registrationStatus === 'CONFIRMED'
                      ? 'Confirmed'
                      : registration.registrationStatus === 'WAITLISTED'
                        ? 'Waitlisted'
                        : 'Cancelled'}
                  </dd>
                </div>
                {latestRegistrationIds.get(registration.eventId) === registration.id &&
                  <AttendanceInformation eventId={registration.eventId} />}
                {registration.registrationStatus === 'WAITLISTED' &&
                  registration.waitlistPosition !== null && (
                    <div>
                      <dt>Current waitlist position</dt>
                      <dd>{registration.waitlistPosition} (may change as the queue changes)</dd>
                    </div>
                  )}
                <div><dt>Registered at</dt><dd>{registration.registeredAt}</dd></div>
                {registration.cancelledAt !== null && (
                  <div><dt>Cancelled at</dt><dd>{registration.cancelledAt}</dd></div>
                )}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}