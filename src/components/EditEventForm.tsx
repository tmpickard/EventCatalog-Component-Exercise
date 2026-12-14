import { useNavigate, useParams } from 'react-router-dom';
import type { Event } from '../types/event';
import EventForm from './EventForm';

interface EditEventFormProps {
  events: Event[];
  onUpdateEvent: (event: Event) => void;
}

export default function EditEventForm({ events, onUpdateEvent }: EditEventFormProps) {
  const navigate = useNavigate();
  const { eventId } = useParams();
  const eventToEdit = events.find((event) => event.id === Number(eventId));

  if (!eventToEdit) {
    return (
      <section className="create-event-page">
        <h1 tabIndex={-1}>Event not found</h1>
        <button type="button" onClick={() => navigate('/events')}>
          Back to Event Catalog
        </button>
      </section>
    );
  }

  return (
    <EventForm
      key={eventToEdit.id}
      mode={{ type: 'edit', event: eventToEdit }}
      onSubmit={async (eventInput) =>
        onUpdateEvent({
          ...eventToEdit,
          ...eventInput,
        })
      }
      onCancel={() => navigate('/events')}
    />
  );
}
