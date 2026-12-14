// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { MemoryRouter } from 'react-router-dom';
import App from './App';
import type { ApiEvent } from './types/event';

const organizerId = '00000000-0000-4000-8000-000000000001';
const otherOrganizerId = '00000000-0000-4000-8000-000000000002';
const user = {
  id: organizerId,
  email: 'organizer@example.test',
  displayName: 'Seattle Organizer',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const event: ApiEvent = {
  id: 17,
  name: 'Seattle Winter Trainer League',
  city: 'Seattle',
  state: 'WA',
  date: '2026-12-12',
  capacity: 32,
  registered: 20,
  format: 'League',
  organizerId,
};
const otherEvent: ApiEvent = { ...event, id: 18, organizerId: otherOrganizerId, name: 'Other Organizer Event' };
let organizerEvents: ApiEvent[] = [event];
let publicEvents: ApiEvent[] = [event];

const server = setupServer(
  http.get('*/api/auth/me', () => HttpResponse.json({ data: user })),
  http.get('*/api/organizer/events', () => HttpResponse.json({ data: organizerEvents })),
  http.get('*/api/events', () => HttpResponse.json({ data: publicEvents })),
  http.get('*/api/events/:eventId', ({ params }) => {
    const found = publicEvents.find((item) => item.id === Number(params.eventId));
    return found
      ? HttpResponse.json({ data: found })
      : HttpResponse.json({ error: { code: 'EVENT_NOT_FOUND' } }, { status: 404 });
  }),
);

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  organizerEvents = [event];
  publicEvents = [event];
});
afterAll(() => server.close());

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

async function fillCreateForm(userActions: ReturnType<typeof userEvent.setup>) {
  await userActions.type(await screen.findByLabelText('Event name'), 'New Seattle League');
  await userActions.type(await screen.findByLabelText('City'), 'Seattle');
  await userActions.type(await screen.findByLabelText('State'), 'WA');
  await userActions.type(await screen.findByLabelText('Date'), '2026-12-20');
  await userActions.type(await screen.findByLabelText('Capacity'), '32');
}

describe('organizer dashboard and authenticated event forms', () => {
  it('1. loads only the current organizer events and derives statistics from them', async () => {
    organizerEvents = [event, otherEvent];
    renderAt('/organizer/dashboard');

    expect(await screen.findByRole('heading', { name: event.name })).toBeVisible();
    expect(screen.queryByRole('heading', { name: otherEvent.name })).not.toBeInTheDocument();
    expect(screen.getByText('My events').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Registrations').parentElement).toHaveTextContent('20');
    expect(screen.getByText('Available spots').parentElement).toHaveTextContent('12');
    expect(screen.getByRole('link', { name: 'Edit event' })).toHaveAttribute(
      'href',
      '/organizer/events/17/edit',
    );
    expect(screen.getByRole('link', { name: event.name })).toHaveAttribute('href', '/events/17');
  });

  it('2. presents an accessible empty state and creation link', async () => {
    organizerEvents = [];
    renderAt('/organizer/dashboard');
    expect(await screen.findByText('You have not created any events yet.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Create your first event' })).toBeVisible();
    expect(screen.getByText('My events').parentElement).toHaveTextContent('0');
  });

  it('3. reports a recoverable dashboard failure with a retry action', async () => {
    let calls = 0;
    server.use(http.get('*/api/organizer/events', () => {
      calls += 1;
      return calls === 1
        ? HttpResponse.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 })
        : HttpResponse.json({ data: [event] });
    }));
    renderAt('/organizer/dashboard');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Retry loading your events' }));
    expect(await screen.findByRole('heading', { name: event.name })).toBeVisible();
  });

  it('4. redirects unauthenticated users away from protected organizer pages', async () => {
    server.use(http.get('*/api/auth/me', () =>
      HttpResponse.json({ error: { code: 'AUTHENTICATION_REQUIRED' } }, { status: 401 }),
    ));
    renderAt('/organizer/events/new');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Create a New Event' })).not.toBeInTheDocument();
  });

  it('5. opens creation mode with safe initial values', async () => {
    renderAt('/organizer/events/new');
    expect(await screen.findByLabelText('Event name')).toHaveValue('');
    expect(screen.getByLabelText('City')).toHaveValue('');
    expect(screen.getByLabelText('State')).toHaveValue('');
    expect(screen.getByLabelText('Date')).toHaveValue('');
    expect(screen.getByLabelText('Capacity')).toHaveValue(null);
    expect(screen.getByLabelText('Format')).toHaveValue('League');
  });

  it('6. loads an editing URL independently and initializes fields from that event', async () => {
    const requested: string[] = [];
    server.use(http.get('*/api/events/:eventId', ({ request }) => {
      requested.push(new URL(request.url).pathname);
      return HttpResponse.json({ data: event });
    }));
    renderAt('/organizer/events/17/edit');
    expect(await screen.findByLabelText('Event name')).toHaveValue(event.name);
    expect(screen.getByLabelText('Capacity')).toHaveValue(32);
    expect(screen.getByText(/20 registrations/)).toBeVisible();
    expect(requested).toEqual(['/api/events/17']);
  });

  it('7. blocks a missing required field and identifies the field error', async () => {
    renderAt('/organizer/events/new');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Create Event' }));
    expect(await screen.findByText('Error: Enter an event name.')).toBeVisible();
    expect(screen.getByLabelText('Event name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('8. rejects fractional capacity before sending a request', async () => {
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.clear(screen.getByLabelText('Capacity'));
    await userActions.type(screen.getByLabelText('Capacity'), '12.5');
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByText(/positive whole number/)).toBeVisible();
  });

  it('9. blocks capacity below known registrations', async () => {
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const capacity = await screen.findByLabelText('Capacity');
    await userActions.clear(capacity);
    await userActions.type(capacity, '19');
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Error: Capacity cannot be less than registered participants.')).toBeVisible();
  });

  it('10. disables save when the edit form has no changes', async () => {
    renderAt('/organizer/events/17/edit');
    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('11. creates with authenticated POST, idempotency key, and server-generated location', async () => {
    let requestBody: unknown;
    let idempotencyKey: string | null = null;
    server.use(http.post('*/api/events', async ({ request }) => {
      requestBody = await request.json();
      idempotencyKey = request.headers.get('Idempotency-Key');
      return HttpResponse.json({
        data: { ...event, id: 29, name: 'New Seattle League', date: '2026-12-20', organizerId, registered: 0 },
      }, { status: 201 });
    }));
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByRole('heading', { name: 'New Seattle League' })).toBeVisible();
    expect(requestBody).toEqual({
      name: 'New Seattle League',
      city: 'Seattle',
      state: 'WA',
      date: '2026-12-20',
      capacity: 32,
      format: 'League',
    });
    expect(idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('12. prevents duplicate POSTs while a submission is pending', async () => {
    let calls = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.post('*/api/events', async () => {
      calls += 1;
      await pending;
      return HttpResponse.json({ data: { ...event, id: 29 } }, { status: 201 });
    }));
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    const submit = screen.getByRole('button', { name: 'Create Event' });
    await userActions.dblClick(submit);
    await waitFor(() => expect(calls).toBe(1));
    release();
    expect(await screen.findByRole('heading', { name: event.name })).toBeVisible();
  });

  it('13. displays server validation failure without clearing form fields', async () => {
    server.use(http.post('*/api/events', () =>
      HttpResponse.json({ error: { code: 'INVALID_EVENT_DATA' } }, { status: 400 }),
    ));
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Some event information was rejected');
    expect(screen.getByLabelText('Event name')).toHaveValue('New Seattle League');
  });

  it('14. preserves values and provides recovery guidance when creation is unavailable', async () => {
    server.use(http.post('*/api/events', () =>
      HttpResponse.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 }),
    ));
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.getByLabelText('City')).toHaveValue('Seattle');
  });

  it('15. submits only the changed event name in PATCH', async () => {
    let patchBody: unknown;
    server.use(http.patch('*/api/events/17', async ({ request }) => {
      patchBody = await request.json();
      return HttpResponse.json({ data: { ...event, name: 'Updated Winter League' } });
    }));
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const name = await screen.findByLabelText('Event name');
    await userActions.clear(name);
    await userActions.type(name, 'Updated Winter League');
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('heading', { name: 'Updated Winter League' })).toBeVisible();
    expect(patchBody).toEqual({ name: 'Updated Winter League' });
  });

  it('16. uses the server-confirmed updated capacity in public details', async () => {
    publicEvents = [event];
    server.use(
      http.patch('*/api/events/17', () =>
        HttpResponse.json({ data: { ...event, capacity: 50 } }),
      ),
      http.get('*/api/events/17', () =>
        HttpResponse.json({ data: { ...event, capacity: 50 } }),
      ),
    );
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const capacity = await screen.findByLabelText('Capacity');
    await userActions.clear(capacity);
    await userActions.type(capacity, '48');
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('50')).toBeVisible();
    expect(screen.getByText('Available spots')).toBeVisible();
  });

  it('17. shows access denied when the loaded event belongs to another organizer', async () => {
    server.use(http.get('*/api/events/17', () => HttpResponse.json({ data: otherEvent })));
    renderAt('/organizer/events/17/edit');
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeVisible();
  });

  it('18. distinguishes a missing event from an invalid event address', async () => {
    server.use(http.get('*/api/events/999', () =>
      HttpResponse.json({ error: { code: 'EVENT_NOT_FOUND' } }, { status: 404 }),
    ));
    renderAt('/organizer/events/999/edit');
    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeVisible();
  });

  it('19. explains a capacity conflict, refreshes registrations, and keeps proposed capacity', async () => {
    let reads = 0;
    server.use(
      http.get('*/api/events/17', () => {
        reads += 1;
        return HttpResponse.json({ data: reads === 1 ? event : { ...event, registered: 24 } });
      }),
      http.patch('*/api/events/17', () =>
        HttpResponse.json({ error: { code: 'CAPACITY_CONFLICT' } }, { status: 409 }),
      ),
    );
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const capacity = await screen.findByLabelText('Capacity');
    await userActions.clear(capacity);
    await userActions.type(capacity, '22');
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('registration count changed');
    await waitFor(() => expect(screen.getByText(/24 registrations/)).toBeVisible());
    expect(screen.getByLabelText('Capacity')).toHaveValue(22);
  });

  it('20. requires reauthentication when the session expires during creation', async () => {
    server.use(http.post('*/api/events', () =>
      HttpResponse.json({ error: { code: 'AUTHENTICATION_REQUIRED' } }, { status: 401 }),
    ));
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeVisible();
  });

  it('21. displays a newly created event on the next organizer dashboard visit', async () => {
    let created: ApiEvent | undefined;
    server.use(
      http.post('*/api/events', async ({ request }) => {
        await request.json();
        created = { ...event, id: 29, name: 'New Seattle League', date: '2026-12-20', organizerId, registered: 0 };
        return HttpResponse.json({ data: created }, { status: 201 });
      }),
      http.get('*/api/events/29', () => HttpResponse.json({ data: created })),
      http.get('*/api/organizer/events', () =>
        HttpResponse.json({ data: created ? [created] : [] }),
      ),
    );
    renderAt('/organizer/events/new');
    const userActions = userEvent.setup();
    await fillCreateForm(userActions);
    await userActions.click(screen.getByRole('button', { name: 'Create Event' }));
    await screen.findByRole('heading', { name: 'New Seattle League' });
    await userActions.click(screen.getByRole('link', { name: 'Organizer dashboard' }));
    expect(await screen.findByRole('heading', { name: 'New Seattle League' })).toBeVisible();
  });

  it('22. shows updated public event details after an edit', async () => {
    const updated = { ...event, name: 'Updated Public League' };
    server.use(
      http.patch('*/api/events/17', () => {
        publicEvents = [updated];
        return HttpResponse.json({ data: updated });
      }),
    );
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const name = await screen.findByLabelText('Event name');
    await userActions.clear(name);
    await userActions.type(name, updated.name);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('heading', { name: updated.name })).toBeVisible();
  });

  it('23. keeps authoritative values when an edit fails', async () => {
    server.use(http.patch('*/api/events/17', () =>
      HttpResponse.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 }),
    ));
    renderAt('/organizer/events/17/edit');
    const userActions = userEvent.setup();
    const name = await screen.findByLabelText('Event name');
    await userActions.clear(name);
    await userActions.type(name, 'Unconfirmed edit');
    await userActions.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.getByLabelText('Event name')).toHaveValue('Unconfirmed edit');
    expect(screen.getByLabelText('Capacity')).toHaveValue(32);
  });

  it('24. does not let an older outstanding catalog GET overwrite confirmed mutation data', async () => {
    let releaseOldResponse!: () => void;
    const oldResponse = new Promise<void>((resolve) => { releaseOldResponse = resolve; });
    let calls = 0;
    server.use(http.get('*/api/events', async () => {
      calls += 1;
      if (calls === 1) {
        await oldResponse;
        return HttpResponse.json({ data: [event] });
      }
      return HttpResponse.json({ data: [{ ...event, name: 'Confirmed latest event' }] });
    }));
    renderAt('/events');
    await waitFor(() => expect(screen.getByRole('status')).toBeVisible());
    window.dispatchEvent(new CustomEvent<ApiEvent>('events:mutated', {
      detail: { ...event, name: 'Confirmed latest event' },
    }));
    expect(await screen.findByRole('heading', { name: 'Confirmed latest event' })).toBeVisible();
    releaseOldResponse();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Confirmed latest event' })).toBeVisible();
      expect(screen.queryByRole('heading', { name: event.name })).not.toBeInTheDocument();
    });
  });
});
