import { useEffect } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getConfirmedEventFromState } from '../api/eventApi';
import useEvent from '../hooks/useEvent';
import { getErrorMessage } from '../hooks/useEvents';
import SupportReference from './SupportReference';
import RegistrationPanel from './RegistrationPanel';

function parseEventId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }

  const eventId = Number(value);
  return Number.isSafeInteger(eventId) && eventId > 0 ? eventId : null;
}

function EventDetails() {
  const { eventId: eventIdParameter } = useParams();
  const eventId = parseEventId(eventIdParameter);
  const request = useEvent(eventId);
  const location = useLocation();
  const navigate = useNavigate();
  const confirmedEvent = getConfirmedEventFromState(location.state);
  const hasConfirmedEvent = confirmedEvent !== null && confirmedEvent.id === eventId;
  useEffect(() => {
    if (hasConfirmedEvent && request.status === 'success' && !request.refreshing) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [hasConfirmedEvent, location.pathname, navigate, request]);
  const pageTitle =
    request.status === 'success'
      ? `${request.event.name} | Trainer Events`
      : request.status === 'error' && request.error.kind === 'not_found'
        ? 'Event Not Found | Trainer Events'
        : hasConfirmedEvent && confirmedEvent !== null
          ? `${confirmedEvent.name} | Trainer Events`
          : request.status === 'invalid'
            ? 'Invalid Event | Trainer Events'
            : 'Event Details | Trainer Events';

  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  if (request.status === 'invalid') {
    return (
      <section className="create-event-page">
        <Link to="/events" className="button-link">
          Back to Event Catalog
        </Link>
        <h1 tabIndex={-1}>Invalid event</h1>
        <p>The event address must contain a valid event identifier.</p>
      </section>
    );
  }

  if (request.status === 'loading' && !hasConfirmedEvent) {
    return (
      <section className="request-state" aria-busy="true">
        <Link to="/events" className="button-link">
          Back to Event Catalog
        </Link>
        <h1>Loading event details...</h1>
        <p role="status">Loading event details...</p>
      </section>
    );
  }

  if (request.status === 'error') {
    const notFound = request.error.kind === 'not_found';
    const title = notFound
      ? 'Event not found'
      : request.error.kind === 'invalid_request'
        ? 'Invalid event'
        : 'Unable to Load Event';
    return (
      <section className="request-state" role="alert" aria-atomic="true">
        <Link to="/events" className="button-link">
          Back to Event Catalog
        </Link>
        <h1>{title}</h1>
        <p>{getErrorMessage(request.error.kind)}</p>
        <SupportReference requestId={request.error.requestId} />
        {!notFound && (
          <button type="button" onClick={request.refresh}>
            Retry loading event
          </button>
        )}
      </section>
    );
  }

  const event = request.status === 'success' ? request.event : confirmedEvent;
  if (event === null) return null;

  return (
    <section className="event-details">
      <Link
        to="/events"
        state={{ focusEventId: event.id }}
        className="button-link"
      >
        Back to Event Catalog
      </Link>
      <h1 tabIndex={-1}>{event.name}</h1>
      <dl>
        <div>
          <dt>Date</dt>
          <dd>{event.date}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd>{event.city}, {event.state}</dd>
        </div>
        <div>
          <dt>Format</dt>
          <dd>{event.format}</dd>
        </div>
        <div>
          <dt>Capacity</dt>
          <dd>{event.capacity}</dd>
        </div>
        <div>
          <dt>Registered</dt>
          <dd>{event.registered}</dd>
        </div>
        <div>
          <dt>Available spots</dt>
          <dd>{event.capacity - event.registered}</dd>
        </div>
      </dl>
      <RegistrationPanel
        event={event}
        onAvailabilityMayHaveChanged={request.refresh}
      />
    </section>
  );
}

export default EventDetails;