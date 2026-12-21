import { Link } from 'react-router-dom';
import useMyRegistrations from '../hooks/useMyRegistrations';
import SupportReference from '../components/SupportReference';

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