import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/apiClient';
import { createEvent, notifyEventsMutated } from '../api/eventApi';
import EventForm from '../components/EventForm';
import type { CreateEventInput } from '../types/event';

function getCreationErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'The event could not be created. Please try again.';
  switch (error.kind) {
    case 'invalid_request':
      return 'Some event information was rejected. Check the fields and try again.';
    case 'unauthorized':
      return 'Your session has expired. Log in again before creating this event.';
    case 'forbidden':
      return 'This request was not allowed. Refresh the page and try again.';
    case 'unavailable':
      return 'The event service is temporarily unavailable. Your entries are saved; try again shortly.';
    case 'network':
      return 'We could not confirm whether the event was created. Retry safely; this request uses the same idempotency key.';
    case 'server':
      return 'The event service encountered an error. Your entries are saved; please try again later.';
    default:
      return error.message;
  }
}

export default function CreateEventPage() {
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [supportRequestId, setSupportRequestId] = useState<string | undefined>();
  const requestRef = useRef<string | null>(null);

  const handleSubmit = async (input: CreateEventInput) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setSubmitError('');
    setSupportRequestId(undefined);
    requestRef.current ??= crypto.randomUUID();

    try {
      const created = await createEvent(input, requestRef.current);
      requestRef.current = null;
      notifyEventsMutated(created);
      navigate(`/events/${created.id}`, { state: { confirmedEvent: created } });
    } catch (error: unknown) {
      setSubmitError(getCreationErrorMessage(error));
      setSupportRequestId(error instanceof ApiError ? error.requestId : undefined);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <EventForm
      mode={{ type: 'create' }}
      onSubmit={handleSubmit}
      isSubmitting={isSubmitting}
      submitError={submitError}
      supportRequestId={supportRequestId}
      onCancel={() => navigate('/organizer/dashboard')}
    />
  );
}
