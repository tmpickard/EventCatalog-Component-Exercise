import type { CreateEventInput } from '../types/event';
import { useNavigate } from 'react-router-dom';
import EventForm from './EventForm';

interface CreateEventFormProps {
  onCreateEvent: (event: CreateEventInput) => void;
}

export default function CreateEventForm({ onCreateEvent }: CreateEventFormProps) {
  const navigate = useNavigate();
  return (
    <EventForm
      mode={{ type: 'create' }}
      onSubmit={async (event) => onCreateEvent(event)}
      onCancel={() => navigate('/events')}
    />
  );
}