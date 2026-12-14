import type { CreateEventInput } from '../types/event';

export type EventFormValues = Omit<CreateEventInput, 'capacity'> & {
  capacity: string;
};

export type EventFormField = 'name' | 'city' | 'state' | 'date' | 'capacity';
export type EventFormErrors = Partial<Record<EventFormField, string>>;

const supportedStates = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID',
  'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS',
  'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK',
  'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV',
  'WI', 'WY',
]);

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month ?? 1) - 1 &&
    date.getUTCDate() === day;
}

export function validateEventForm(
  values: EventFormValues,
  registeredParticipants = 0,
): EventFormErrors {
  const errors: EventFormErrors = {};

  if (!values.name.trim()) errors.name = 'Enter an event name.';
  else if (values.name.trim().length > 150) errors.name = 'Event name must be 150 characters or fewer.';
  if (!values.city.trim()) errors.city = 'Enter a city.';
  else if (values.city.trim().length > 100) errors.city = 'City must be 100 characters or fewer.';
  if (!values.state.trim()) errors.state = 'Enter a state.';
  else if (!supportedStates.has(values.state.trim().toUpperCase())) errors.state = 'Enter a valid two-letter state.';
  if (!values.date) errors.date = 'Choose a date.';
  else if (!isCalendarDate(values.date)) errors.date = 'Choose a valid calendar date.';
  if (!values.capacity.trim()) {
    errors.capacity = 'Enter a capacity.';
  } else if (!Number.isFinite(Number(values.capacity)) || Number(values.capacity) <= 0) {
    errors.capacity = 'Capacity must be greater than zero.';
  } else if (!/^\d+$/.test(values.capacity) || !Number.isSafeInteger(Number(values.capacity)) ||
    Number(values.capacity) > 2_147_483_647) {
    errors.capacity = 'Capacity must be a positive whole number within the allowed limit.';
  } else if (Number(values.capacity) < registeredParticipants) {
    errors.capacity = 'Capacity cannot be less than registered participants.';
  }

  return errors;
}
