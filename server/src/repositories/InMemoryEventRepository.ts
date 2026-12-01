import { initialEvents } from '../data/events.js';
import type { Event, EventChanges, EventFormat, NewEvent } from '../types/event.js';
import type {
  CreateEventResult,
  DeleteEventResult,
  EventRepository,
  RepositoryReadResult,
  UpdateEventResult,
} from './EventRepository.js';

export function createInMemoryEventRepository(
  seed: readonly Event[] = initialEvents,
): EventRepository {
  const events = seed.map((event) => ({ ...event }));
  let nextId = events.reduce((maxId, event) => Math.max(maxId, event.id), 0) + 1;

  const matchingEvents = (format?: EventFormat): readonly Event[] =>
    events
      .filter((event) => format === undefined || event.format === format)
      .map((event) => ({ ...event }));

  return {
    async findAll(format): Promise<RepositoryReadResult<readonly Event[]>> {
      return { status: 'ok', value: matchingEvents(format) };
    },

    async findById(id): Promise<RepositoryReadResult<Event | undefined>> {
      const event = events.find((candidate) => candidate.id === id);
      return { status: 'ok', value: event === undefined ? undefined : { ...event } };
    },

    async findByOrganizer(organizerId, format): Promise<RepositoryReadResult<readonly Event[]>> {
      return {
        status: 'ok',
        value: matchingEvents(format).filter((event) => event.organizerId === organizerId),
      };
    },

    async create(input: NewEvent, organizerId): Promise<CreateEventResult> {
      if (!Number.isSafeInteger(nextId) || nextId <= 0) {
        return { status: 'failure' };
      }

      const event: Event = { ...input, id: nextId, registered: 0, organizerId };
      nextId += 1;
      events.push(event);
      return { status: 'created', event: { ...event } };
    },

    async update(id, organizerId, changes): Promise<UpdateEventResult> {
      const event = events.find((candidate) => candidate.id === id);
      if (event === undefined) {
        return { status: 'not-found' };
      }
      if (event.organizerId !== organizerId) {
        return { status: 'forbidden' };
      }
      if (changes.capacity !== undefined && changes.capacity < event.registered) {
        return { status: 'capacity-conflict' };
      }

      applyChanges(event, changes);
      return { status: 'updated', event: { ...event } };
    },

    async delete(id, organizerId): Promise<DeleteEventResult> {
      const index = events.findIndex((event) => event.id === id);
      if (index === -1) {
        return 'not-found';
      }
      if (events[index]?.organizerId !== organizerId) {
        return 'forbidden';
      }

      events.splice(index, 1);
      return 'deleted';
    },
  };
}

function applyChanges(event: Event, changes: EventChanges): void {
  if (changes.name !== undefined) event.name = changes.name;
  if (changes.city !== undefined) event.city = changes.city;
  if (changes.state !== undefined) event.state = changes.state;
  if (changes.date !== undefined) event.date = changes.date;
  if (changes.capacity !== undefined) event.capacity = changes.capacity;
  if (changes.format !== undefined) event.format = changes.format;
}
