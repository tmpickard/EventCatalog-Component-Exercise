import type { Event, ResultsDensity } from '../types/event';
import EventCard from './EventCard';

interface EventCatalogProps {
  events: Event[];
  totalCount: number;
  density?: ResultsDensity;
}

function EventCatalog({
  events,
  totalCount,
  density = 'compact',
}: EventCatalogProps) {
  return (
    <section>
      <h2>Upcoming Events</h2>
      <p className="event-results-status" role="status" aria-atomic="true">
        Showing {events.length} of {totalCount} events.
      </p>

      {events.map((event) => (
        <EventCard
          key={event.id}
          event={event}
          density={density}
        />
      ))}

      {events.length === 0 && (
        <p>
          {totalCount === 0
            ? 'There are no events available yet.'
            : 'No events match your current filters.'}
        </p>
      )}
    </section>
  );
}

export default EventCatalog;