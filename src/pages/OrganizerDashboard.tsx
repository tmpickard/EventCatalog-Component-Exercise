import { Link } from 'react-router-dom';
import useAuth from '../auth/useAuth';
import { getErrorMessage } from '../hooks/useEvents';
import useOrganizerEvents from '../hooks/useOrganizerEvents';
import SupportReference from '../components/SupportReference';

function OrganizerWelcome({
  displayName,
  email,
  createdAt,
}: {
  displayName: string;
  email: string;
  createdAt: string;
}) {
  return (
    <>
      <h1>Organizer dashboard</h1>
      <p>Welcome back, {displayName}</p>
      <section aria-label="Account information">
        <dl>
          <dt>Email</dt>
          <dd>{email}</dd>
          <dt>Account created</dt>
          <dd>{new Date(createdAt).toLocaleString()}</dd>
        </dl>
      </section>
    </>
  );
}

export default function OrganizerDashboard() {
  const { state: authState } = useAuth();
  const request = useOrganizerEvents(
    authState.status === 'authenticated' ? authState.user.id : null,
  );
  if (authState.status !== 'authenticated') return null;
  const welcome = (
    <OrganizerWelcome
      displayName={authState.user.displayName}
      email={authState.user.email}
      createdAt={authState.user.createdAt}
    />
  );

  if (request.status === 'loading') {
    return <>{welcome}<section className="request-state" aria-busy="true"><p role="status">Loading your events...</p></section></>;
  }
  if (request.status === 'error') {
    return (
      <>
        {welcome}
        <section className="request-state" role="alert">
          <h2>Unable to load your events</h2>
          <p>{getErrorMessage(request.error.kind)}</p>
          <SupportReference requestId={request.error.requestId} />
          <button type="button" onClick={request.refresh}>Retry loading your events</button>
        </section>
      </>
    );
  }

  const events = request.events.filter((event) => event.organizerId === authState.user.id);
  const registrations = events.reduce((total, event) => total + event.registered, 0);
  const availableSpots = events.reduce(
    (total, event) => total + event.capacity - event.registered,
    0,
  );
  const waitlisted = events.reduce((total, event) => total + (event.waitlistCount ?? 0), 0);

  return (
    <section className="organizer-dashboard">
      <div className="organizer-dashboard-heading">
        <div>
          {welcome}
        </div>
        <Link className="button-link" to="/organizer/events/new">Create event</Link>
      </div>

      <section aria-label="Event statistics" className="organizer-statistics">
        <div><h2>My events</h2><p>{events.length}</p></div>
        <div><h2>Registrations</h2><p>{registrations}</p></div>
        <div><h2>Available spots</h2><p>{availableSpots}</p></div>
        <div><h2>Waitlisted participants</h2><p>{waitlisted}</p></div>
      </section>

      <section aria-labelledby="organizer-events-heading">
        <div className="organizer-events-heading">
          <h2 id="organizer-events-heading">My community events</h2>
          <button type="button" onClick={request.refresh} disabled={request.refreshing}>
            {request.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
        {request.refreshing && <p role="status">Refreshing your events...</p>}
        {request.refreshError && (
          <div role="alert">
            <p>{getErrorMessage(request.refreshError.kind)}</p>
            <SupportReference requestId={request.refreshError.requestId} />
            <button type="button" onClick={request.refresh}>Retry refresh</button>
          </div>
        )}
        {events.length === 0 ? (
          <div className="request-state">
            <p>You have not created any events yet.</p>
            <Link to="/organizer/events/new">Create your first event</Link>
          </div>
        ) : (
          <ul className="organizer-event-list">
            {events.map((event) => (
              <li key={event.id}>
                <article className="organizer-event">
                  <div>
                    <h3><Link to={`/events/${event.id}`}>{event.name}</Link></h3>
                    <p>{event.format} · {new Date(`${event.date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</p>
                  </div>
                  <p>
                    {event.registered} / {event.capacity} registered · {event.capacity - event.registered} available
                    {' · '}{event.waitlistCount ?? 0} waitlisted
                  </p>
                  <Link to={`/organizer/events/${event.id}/edit`}>Edit event</Link>
                  {' · '}
                  <Link to={`/organizer/events/${event.id}/check-in`}>Check-in roster</Link>
                </article>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
