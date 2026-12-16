// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import App from './App';
import type { Event } from './types/event';

const organizerId = '00000000-0000-4000-8000-000000000001';
const seattleLeague: Event = {
  id: 17,
  name: 'Seattle Trainer League',
  city: 'Seattle',
  state: 'WA',
  date: '2026-12-12',
  capacity: 32,
  registered: 20,
  format: 'League',
  organizerId,
};
const portlandTournament: Event = {
  id: 18,
  name: 'Portland Open',
  city: 'Portland',
  state: 'OR',
  date: '2026-12-19',
  capacity: 24,
  registered: 24,
  format: 'Tournament',
  organizerId,
};
const events = [seattleLeague, portlandTournament];
const server = setupServer(
  http.get('*/api/auth/me', () =>
    HttpResponse.json(
      { error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } },
      { status: 401 },
    ),
  ),
);

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  window.localStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => window.localStorage.clear());

function renderApp(path = '/events') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function renderAppWithNavigation(path = '/events/17') {
  function NavigationControls() {
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => navigate('/events/17')}>Open event 17</button>
        <button type="button" onClick={() => navigate('/events/18')}>Open event 18</button>
        <App />
      </>
    );
  }

  return render(
    <MemoryRouter initialEntries={[path]}>
      <NavigationControls />
    </MemoryRouter>,
  );
}

function eventsResponse(items: Event[] = events) {
  return HttpResponse.json({ data: items });
}

function eventResponse(event: Event = seattleLeague) {
  return HttpResponse.json({ data: event });
}

function mockCatalog(items: Event[] = events) {
  server.use(http.get('*/api/events', () => eventsResponse(items)));
}

function mockEvent(event: Event = seattleLeague) {
  server.use(http.get('*/api/events/:eventId', () => eventResponse(event)));
}

describe('API-backed event catalog', () => {
  it('1. retrieves and displays database event data and available capacity', async () => {
    mockCatalog([seattleLeague]);

    renderApp();

    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
    expect(screen.getByText('Available spots: 12')).toBeVisible();
  });

  it('2. displays loading while the catalog request is pending', async () => {
    let releaseRequest!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    server.use(
      http.get('*/api/events', async () => {
        await pending;
        return eventsResponse();
      }),
    );

    renderApp();

    expect(screen.getByRole('status')).toHaveTextContent('Loading upcoming events');
    releaseRequest();
    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
  });

  it('3. distinguishes a successfully empty catalog', async () => {
    mockCatalog([]);

    renderApp();

    expect(await screen.findByText('There are no events available yet.')).toBeVisible();
    expect(screen.getByText('Showing 0 of 0 events.')).toBeVisible();
  });

  it('4. provides a recoverable message for a 503 response', async () => {
    server.use(
      http.get('*/api/events', () =>
        HttpResponse.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 }),
      ),
    );

    renderApp();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'temporarily unavailable',
    );
    expect(screen.getByRole('button', { name: 'Retry loading events' })).toBeVisible();
  });

  it('5. explains a network connection failure', async () => {
    server.use(http.get('*/api/events', () => HttpResponse.error()));

    renderApp();

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to connect');
    expect(screen.queryByText(/Support reference:/)).not.toBeInTheDocument();
  });

  it('shows a real backend support reference for an unexpected server failure', async () => {
    const requestId = 'req-12345678-1234-4234-8234-123456789abc';
    server.use(
      http.get('*/api/events', () =>
        HttpResponse.json(
          { error: { code: 'INTERNAL_SERVER_ERROR', message: 'SQL connection password leaked' } },
          { status: 500, headers: { 'X-Request-ID': requestId } },
        ),
      ),
    );

    renderApp();

    expect(await screen.findByText(requestId)).toBeVisible();
    expect(screen.getByText(/service encountered an error/i)).toBeVisible();
    expect(screen.queryByText(/SQL connection password leaked/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy reference' })).toBeVisible();
  });

  it('6. retries a failed initial request and displays the successful response', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/events', () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ error: { message: 'Unavailable' } }, { status: 503 })
          : eventsResponse([seattleLeague]);
      }),
    );

    renderApp();
    await userEvent.setup().click(
      await screen.findByRole('button', { name: 'Retry loading events' }),
    );

    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
    expect(calls).toBe(2);
  });

  it('7. retrieves individual event details from the API', async () => {
    mockEvent();

    renderApp('/events/17');

    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
    expect(screen.getByText('Available spots')).toBeVisible();
    expect(screen.getByText('12')).toBeVisible();
  });

  it('restores focus to the originating event link after returning from details', async () => {
    mockCatalog([seattleLeague]);
    mockEvent();
    const user = userEvent.setup();

    renderApp();
    await screen.findByRole('heading', { name: seattleLeague.name });
    await user.click(screen.getByRole('link', { name: 'View Details' }));
    await screen.findByRole('heading', { name: seattleLeague.name });
    await user.click(screen.getByRole('link', { name: 'Back to Event Catalog' }));
    await screen.findByRole('heading', { name: seattleLeague.name });

    expect(screen.getByRole('link', { name: 'View Details' })).toHaveFocus();
  });

  it('8. presents an API 404 as an event-not-found state', async () => {
    server.use(
      http.get('*/api/events/:eventId', () =>
        HttpResponse.json(
          { error: { code: 'EVENT_NOT_FOUND', message: 'Not found' } },
          { status: 404 },
        ),
      ),
    );

    renderApp('/events/999');

    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry loading event' })).not.toBeInTheDocument();
  });

  it('9. fetches a directly opened event URL without loading the catalog first', async () => {
    const requestedPaths: string[] = [];
    server.use(
      http.get('*/api/events', ({ request }) => {
        requestedPaths.push(new URL(request.url).pathname);
        return eventsResponse();
      }),
      http.get('*/api/events/:eventId', ({ request }) => {
        requestedPaths.push(new URL(request.url).pathname);
        return eventResponse();
      }),
    );

    renderApp('/events/17');

    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
    expect(requestedPaths).toEqual(['/api/events/17']);
  });

  it('10. reports malformed JSON as a controlled response error', async () => {
    server.use(
      http.get('*/api/events', () =>
        HttpResponse.text('{malformed', {
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    renderApp();

    expect(await screen.findByRole('alert')).toHaveTextContent('invalid response');
  });

  it('11. rejects an invalid event response structure', async () => {
    server.use(http.get('*/api/events', () => HttpResponse.json({ data: [{ id: 1 }] })));

    renderApp();

    expect(await screen.findByRole('alert')).toHaveTextContent('invalid response');
  });

  it('12. searches the retrieved event catalog', async () => {
    mockCatalog();

    renderApp();
    await screen.findByRole('heading', { name: seattleLeague.name });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'Portland' },
    });

    expect(screen.getByRole('heading', { name: portlandTournament.name })).toBeVisible();
    expect(screen.queryByRole('heading', { name: seattleLeague.name })).not.toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 2 events.')).toBeVisible();
  });

  it('13. filters the retrieved event catalog by format', async () => {
    mockCatalog();

    renderApp();
    await screen.findByRole('heading', { name: seattleLeague.name });
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'tournament' } });

    expect(screen.getByRole('heading', { name: portlandTournament.name })).toBeVisible();
    expect(screen.queryByRole('heading', { name: seattleLeague.name })).not.toBeInTheDocument();
  });

  it('14. refreshes the catalog with newer server data', async () => {
    const updatedEvent: Event = {
      ...seattleLeague,
      name: 'Seattle Trainer League Updated',
      capacity: 48,
      registered: 30,
    };
    let calls = 0;
    let finishRefresh!: () => void;
    const pendingRefresh = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    server.use(
      http.get('*/api/events', async () => {
        calls += 1;
        if (calls === 1) {
          return eventsResponse([seattleLeague]);
        }
        await pendingRefresh;
        return eventsResponse([updatedEvent, portlandTournament]);
      }),
    );

    renderApp();
    await screen.findByRole('heading', { name: seattleLeague.name });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh events' }));
    expect(screen.getByText('Refreshing events...')).toBeVisible();
    finishRefresh();

    expect(await screen.findByRole('heading', { name: updatedEvent.name })).toBeVisible();
    expect(screen.getByRole('heading', { name: portlandTournament.name })).toBeVisible();
    expect(screen.getByText('Available spots: 18')).toBeVisible();
    expect(screen.getByText('Showing 2 of 2 events.')).toBeVisible();
  });

  it('15. preserves valid catalog data when refresh fails', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/events', () => {
        calls += 1;
        return calls === 1
          ? eventsResponse([seattleLeague])
          : HttpResponse.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 });
      }),
    );

    renderApp();
    await screen.findByRole('heading', { name: seattleLeague.name });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh events' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.getByRole('heading', { name: seattleLeague.name })).toBeVisible();
  });

  it('16. prevents a slower prior event response from replacing the current route', async () => {
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    server.use(
      http.get('*/api/events/:eventId', async ({ params }) => {
        if (params.eventId === '17') {
          await firstResponse;
          return eventResponse(seattleLeague);
        }
        return eventResponse(portlandTournament);
      }),
    );

    renderAppWithNavigation();
    await screen.findByRole('button', { name: 'Open event 18' });
    fireEvent.click(screen.getByRole('button', { name: 'Open event 18' }));

    expect(await screen.findByRole('heading', { name: portlandTournament.name })).toBeVisible();
    releaseFirst();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: portlandTournament.name })).toBeVisible();
      expect(screen.queryByRole('heading', { name: seattleLeague.name })).not.toBeInTheDocument();
    });
  });

  it('17. cancels an outstanding request when its component unmounts', async () => {
    let wasAborted = false;
    server.use(
      http.get('*/api/events', ({ request }) => {
        request.signal.addEventListener('abort', () => {
          wasAborted = true;
        });
        return new Promise(() => {});
      }),
    );
    const view = renderApp();
    await waitFor(() => expect(screen.getByRole('status')).toBeVisible());

    view.unmount();

    await waitFor(() => expect(wasAborted).toBe(true));
  });

  it('18. lets keyboard users activate the retry control', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/events', () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({}, { status: 500 })
          : eventsResponse([seattleLeague]);
      }),
    );

    renderApp();
    const user = userEvent.setup();
    const retry = await screen.findByRole('button', { name: 'Retry loading events' });
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { name: seattleLeague.name })).toBeVisible();
    expect(calls).toBe(2);
  });

  it('shows an invalid identifier message without requesting the API', async () => {
    renderApp('/events/nope');

    expect(screen.getByRole('heading', { name: 'Invalid event' })).toBeVisible();
    expect(await screen.findByText('The event address must contain a valid event identifier.')).toBeVisible();
  });

  it('keeps API failures distinct from missing events', async () => {
    server.use(
      http.get('*/api/events/:eventId', () =>
        HttpResponse.json({ error: { code: 'INTERNAL_SERVER_ERROR' } }, { status: 500 }),
      ),
    );

    renderApp('/events/17');

    expect(await screen.findByRole('heading', { name: 'Unable to Load Event' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry loading event' })).toBeVisible();
  });
});
