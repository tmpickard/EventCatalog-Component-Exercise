import type { Event, EventChanges, EventFormat, NewEvent } from '../types/event.js';

export type RepositoryFailure = 'unavailable' | 'failure';

export type RepositoryReadResult<T> =
  | { status: 'ok'; value: T }
  | { status: RepositoryFailure };

export type CreateEventResult =
  | { status: 'created'; event: Event }
  | { status: 'idempotency-conflict' }
  | { status: 'organizer-not-found' }
  | { status: RepositoryFailure };

export type UpdateEventResult =
  | { status: 'updated'; event: Event }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'capacity-conflict' }
  | { status: 'lifecycle-conflict' }
  | { status: RepositoryFailure };

export type DeleteEventResult =
  | 'deleted'
  | 'not-found'
  | 'forbidden'
  | 'has-registrations'
  | RepositoryFailure;

export interface EventRepository {
  findAll(format?: EventFormat): Promise<RepositoryReadResult<readonly Event[]>>;
  findById(id: number): Promise<RepositoryReadResult<Event | undefined>>;
  findByOrganizer(
    organizerId: string,
    format?: EventFormat,
  ): Promise<RepositoryReadResult<readonly Event[]>>;
  create(input: NewEvent, organizerId: string): Promise<CreateEventResult>;
  createIdempotent(
    input: NewEvent,
    organizerId: string,
    idempotencyKey: string,
  ): Promise<CreateEventResult>;
  update(id: number, organizerId: string, changes: EventChanges): Promise<UpdateEventResult>;
  delete(id: number, organizerId: string): Promise<DeleteEventResult>;
}
