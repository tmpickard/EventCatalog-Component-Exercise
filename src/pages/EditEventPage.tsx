import { useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/apiClient';
import { notifyEventsMutated, updateEvent } from '../api/eventApi';
import EventForm from '../components/EventForm';
import { toCreateEventInput } from '../components/eventFormUtils';
import useEvent from '../hooks/useEvent';
import { getErrorMessage } from '../hooks/useEvents';
import useAuth from '../auth/useAuth';
import type { CreateEventInput } from '../types/event';
import SupportReference from '../components/SupportReference';

function parseEventId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function getUpdateErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'The event could not be updated. Please try again.';
  switch (error.kind) {
    case 'invalid_request':
      return 'Some event information was rejected. Check the fields and try again.';
    case 'unauthorized':
      return 'Your session has expired. Log in again before updating this event.';
    case 'forbidden':
      return 'You do not have permission to edit this event.';
    case 'not_found':
      return 'This event no longer exists.';
    case 'conflict':
      return 'The registration count changed while you were editing. The latest event details have been loaded; review the available spots and adjust capacity.';
    case 'unavailable':
      return 'The event service is temporarily unavailable. Your changes are saved in this form; try again shortly.';
    case 'server':
      return 'The event service encountered an error. Your changes are saved in this form; please try again later.';
    case 'network':
      return 'Unable to confirm the update. Check your connection and try again.';
    default:
      return error.message;
  }
}

export default function EditEventPage() {
  const { eventId: eventIdParameter } = useParams();
  const eventId = parseEventId(eventIdParameter);
  const request = useEvent(eventId);
  const { state: authState } = useAuth();
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [supportRequestId, setSupportRequestId] = useState<string | undefined>();

  if (eventId === null) {
    return <section className="request-state"><h1>Invalid event</h1><p>The event address must contain a valid event identifier.</p></section>;
  }
  if (request.status === 'invalid') {
    return <section className="request-state"><h1>Invalid event</h1><p>The event address must contain a valid event identifier.</p></section>;
  }
  if (request.status === 'loading') {
    return <section className="request-state" aria-busy="true"><h1>Loading event...</h1><p role="status">Loading event details...</p></section>;
  }
  if (request.status === 'error') {
    const notFound = request.error.kind === 'not_found';
    return (
      <section className="request-state" role="alert">
        <h1>{notFound ? 'Event not found' : 'Unable to load event'}</h1>
        <p>{getErrorMessage(request.error.kind)}</p>
        <SupportReference requestId={request.error.requestId} />
        {!notFound && <button type="button" onClick={request.refresh}>Retry loading event</button>}
      </section>
    );
  }

  const event = request.event;
  if (authState.status !== 'authenticated' || event.organizerId !== authState.user.id) {
    return (
      <section className="request-state" role="alert">
        <h1>Access denied</h1>
        <p>You do not have permission to edit this event.</p>
        <Link to="/organizer/dashboard">Return to organizer dashboard</Link>
      </section>
    );
  }

  const handleSubmit = async (input: CreateEventInput) => {
    if (isSubmitting) return;
    const original = toCreateEventInput({
      name: event.name,
      city: event.city,
      state: event.state,
      date: event.date,
      capacity: String(event.capacity),
      format: event.format,
    });
    const changes: Partial<CreateEventInput> = {};
    if (input.name !== original.name) changes.name = input.name;
    if (input.city !== original.city) changes.city = input.city;
    if (input.state !== original.state) changes.state = input.state;
    if (input.date !== original.date) changes.date = input.date;
    if (input.capacity !== original.capacity) changes.capacity = input.capacity;
    if (input.format !== original.format) changes.format = input.format;
    if (Object.keys(changes).length === 0) return;

    setIsSubmitting(true);
    setSubmitError('');
    setSupportRequestId(undefined);
    try {
      const updated = await updateEvent(event.id, changes);
      notifyEventsMutated(updated);
      navigate(`/events/${event.id}`, { state: { confirmedEvent: updated } });
    } catch (error: unknown) {
      setSubmitError(getUpdateErrorMessage(error));
      setSupportRequestId(error instanceof ApiError ? error.requestId : undefined);
      if (error instanceof ApiError && error.kind === 'conflict') request.refresh();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <EventForm
      key={event.id}
      mode={{ type: 'edit', event }}
      onSubmit={handleSubmit}
      isSubmitting={isSubmitting}
      submitError={submitError}
      supportRequestId={supportRequestId}
      onCancel={() => navigate('/organizer/dashboard')}
    />
  );
}
