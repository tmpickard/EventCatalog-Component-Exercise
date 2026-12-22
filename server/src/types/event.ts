export const eventFormats = ['League', 'Tournament', 'Casual'] as const;

export type EventFormat = (typeof eventFormats)[number];

export const eventLifecycleStatuses = [
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'CHECK_IN_OPEN',
  'CHECK_IN_CLOSED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type EventLifecycleStatus = (typeof eventLifecycleStatuses)[number];

export interface Event {
  id: number;
  name: string;
  city: string;
  state: string;
  date: string;
  capacity: number;
  registered: number;
  waitlistCount?: number;
  format: EventFormat;
  organizerId: string;
  lifecycleStatus?: EventLifecycleStatus;
}

export type NewEvent = Omit<Event, 'id' | 'registered' | 'organizerId'>;

export type EventChanges = Partial<
  Pick<NewEvent, 'name' | 'city' | 'state' | 'date' | 'capacity' | 'format'>
>;

export function isEventFormat(value: unknown): value is EventFormat {
  return typeof value === 'string' && eventFormats.some((format) => format === value);
}

export function isEventLifecycleStatus(value: unknown): value is EventLifecycleStatus {
  return typeof value === 'string' &&
    eventLifecycleStatuses.some((status) => status === value);
}
