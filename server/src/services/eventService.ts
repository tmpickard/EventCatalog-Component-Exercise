import { initialEvents } from '../data/events.js';
import type { Event, EventChanges, EventFormat, NewEvent } from '../types/event.js';
import { createInMemoryEventRepository } from '../repositories/InMemoryEventRepository.js';
import type {
  CreateEventResult,
  DeleteEventResult,
  EventRepository,
  RepositoryReadResult,
  UpdateEventResult,
} from '../repositories/EventRepository.js';

export interface EventService {
  getEvents(
    format?: EventFormat,
    organizerId?: string,
  ): Promise<RepositoryReadResult<readonly Event[]>>;
  getEventById(id: number): Promise<RepositoryReadResult<Event | undefined>>;
  createEvent(
    input: NewEvent,
    organizerId: string,
    idempotencyKey?: string,
  ): Promise<CreateEventResult>;
  updateEvent(id: number, organizerId: string, changes: EventChanges): Promise<UpdateEventResult>;
  deleteEvent(id: number, organizerId: string): Promise<DeleteEventResult>;
}

export function createEventService(): EventService;
export function createEventService(seed: readonly Event[]): EventService;
export function createEventService(repository: EventRepository): EventService;
export function createEventService(
  source: readonly Event[] | EventRepository = initialEvents,
): EventService {
  const repository = isEventRepository(source)
    ? source
    : createInMemoryEventRepository(source);

  return {
    getEvents(format, organizerId) {
      return organizerId === undefined
        ? repository.findAll(format)
        : repository.findByOrganizer(organizerId, format);
    },

    getEventById(id) {
      return repository.findById(id);
    },

    createEvent(input, organizerId, idempotencyKey) {
      return idempotencyKey === undefined
        ? repository.create(input, organizerId)
        : repository.createIdempotent(input, organizerId, idempotencyKey);
    },

    updateEvent(id, organizerId, changes) {
      return repository.update(id, organizerId, changes);
    },

    deleteEvent(id, organizerId) {
      return repository.delete(id, organizerId);
    },
  };
}

function isEventRepository(source: readonly Event[] | EventRepository): source is EventRepository {
  return !Array.isArray(source);
}

const defaultEventService = createEventService();

export const getEvents = defaultEventService.getEvents;
export const getEventById = defaultEventService.getEventById;
export const createEvent = defaultEventService.createEvent;
export const updateEvent = defaultEventService.updateEvent;
export const deleteEvent = defaultEventService.deleteEvent;
