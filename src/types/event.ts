export type EventFormat = 'League' | 'Tournament' | 'Casual';
export type EventLifecycleStatus =
  | 'DRAFT'
  | 'REGISTRATION_OPEN'
  | 'REGISTRATION_CLOSED'
  | 'CHECK_IN_OPEN'
  | 'CHECK_IN_CLOSED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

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
  organizerId?: string;
  lifecycleStatus?: EventLifecycleStatus;
}

export interface ApiEvent extends Event {
  organizerId: string;
}

export type EventUpdate = Pick<
  Event,
  'name' | 'city' | 'state' | 'date' | 'capacity' | 'format'
>;

export interface CreateEventInput {
  name: string;
  city: string;
  state: string;
  date: string;
  capacity: number;
  format: EventFormat;
}

export type EventFormatFilter = 'all' | 'league' | 'tournament' | 'casual';
export type EventStatusFilter = 'all' | 'spots-available' | 'almost-full' | 'full';
export type SortOption = 'date-asc' | 'date-desc' | 'name-asc' | 'name-desc';
export type ResultsDensity = 'compact' | 'comfortable';

export interface CatalogPreferences {
  selectedFormat: EventFormatFilter;
  searchQuery: string;
  sortOption: SortOption;
  resultsDensity: ResultsDensity;
}