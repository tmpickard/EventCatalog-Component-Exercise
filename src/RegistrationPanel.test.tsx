// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext, type AuthContextValue } from './auth/AuthContext';
import RegistrationPanel from './components/RegistrationPanel';
import ParticipantRegistrations from './pages/ParticipantRegistrations';
import type { ApiEvent } from './types/event';

const event: ApiEvent = {
  id: 17,
  name: 'Seattle Trainer League',
  city: 'Seattle',
  state: 'WA',
  date: '2099-12-12',
  capacity: 10,
  registered: 9,
  format: 'League',
  organizerId: '00000000-0000-4000-8000-000000000001',
};
const snapshot = {
  eventId: event.id,
  registrationStatus: null,
  registeredAt: null,
  cancelledAt: null,
  capacity: 10,
  registeredCount: 9,
  availableSpots: 1,
  waitlistPosition: null,
  waitlistCount: 0,
};
const authValue: AuthContextValue = {
  state: {
    status: 'authenticated',
    user: {
      id: '00000000-0000-4000-8000-000000000002',
      email: 'participant@example.test',
      displayName: 'Participant',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  },
  login: async () => undefined,
  register: async () => undefined,
  logout: async () => undefined,
  verifySession: async () => undefined,
};
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderPanel(auth: AuthContextValue = authValue) {
  return render(
    <MemoryRouter initialEntries={['/events/17']}>
      <AuthContext.Provider value={auth}>
        <RegistrationPanel event={event} onAvailabilityMayHaveChanged={() => undefined} />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe('participant registration controls', () => {
  it('lets an unauthenticated visitor review availability and sign in without making a private request', async () => {
    let registrationReads = 0;
    server.use(
      http.get('*/api/events/17/registration', () => {
        registrationReads += 1;
        return HttpResponse.json({ data: snapshot });
      }),
    );
    const anonymous: AuthContextValue = {
      ...authValue,
      state: { status: 'anonymous' },
    };

    renderPanel(anonymous);

    expect(await screen.findByRole('link', {
      name: 'Log in to register or join the waitlist for this event',
    }))
      .toHaveAttribute('href', '/login');
    expect(screen.getByText('Available spots: 1')).toBeVisible();
    expect(registrationReads).toBe(0);
  });

  it('prevents a second submit while registration is pending', async () => {
    let releaseRegistration!: () => void;
    const registrationPending = new Promise<void>((resolve) => {
      releaseRegistration = resolve;
    });
    server.use(
      http.get('*/api/events/17/registration', () => HttpResponse.json({ data: snapshot })),
      http.put('*/api/events/17/registration', async () => {
        await registrationPending;
        return HttpResponse.json({
          data: {
            ...snapshot,
            registrationStatus: 'CONFIRMED',
            registeredAt: '2026-10-01T10:00:00.000Z',
            registeredCount: 10,
            availableSpots: 0,
            waitlistPosition: null,
            waitlistCount: 0,
          },
        }, { status: 201 });
      }),
    );

    renderPanel();
    const register = await screen.findByRole('button', { name: 'Register for event' });
    await userEvent.setup().click(register);

    expect(register).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Submitting your participation request');
    releaseRegistration();
    expect(await screen.findByText('Your registration is confirmed.')).toBeVisible();
  });

  it('refreshes availability after a capacity conflict and stops showing the stale spot', async () => {
    let registrationReads = 0;
    const refreshEvent = vi.fn();
    server.use(
      http.get('*/api/events/17/registration', () => {
        registrationReads += 1;
        return HttpResponse.json({
          data: registrationReads === 1
            ? snapshot
            : { ...snapshot, registeredCount: 10, availableSpots: 0 },
        });
      }),
      http.put('*/api/events/17/registration', () =>
        HttpResponse.json(
          { error: { code: 'EVENT_CAPACITY_REACHED', message: 'This event has reached its maximum capacity.' } },
          { status: 409 },
        ),
      ),
    );

    render(
      <MemoryRouter initialEntries={['/events/17']}>
        <AuthContext.Provider value={authValue}>
          <RegistrationPanel event={event} onAvailabilityMayHaveChanged={refreshEvent} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    await userEvent.setup().click(
      await screen.findByRole('button', { name: 'Register for event' }),
    );

    expect(await screen.findByText('Available spots: 0')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('reached its maximum capacity');
    expect(screen.getByText('This event is full.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Join waitlist' })).toBeEnabled();
    expect(registrationReads).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(refreshEvent).toHaveBeenCalled());
  });

  it('joins the waitlist without duplicate submission and shows the current position', async () => {
    const fullSnapshot = {
      ...snapshot,
      registeredCount: 10,
      availableSpots: 0,
    };
    let releaseJoin!: () => void;
    const joinPending = new Promise<void>((resolve) => {
      releaseJoin = resolve;
    });
    let isWaitlisted = false;
    server.use(
      http.get('*/api/events/17/registration', () => HttpResponse.json({
        data: isWaitlisted
          ? {
              ...fullSnapshot,
              registrationStatus: 'WAITLISTED',
              registeredAt: '2026-10-01T10:00:00.000Z',
              waitlistPosition: 1,
              waitlistCount: 4,
            }
          : fullSnapshot,
      })),
      http.put('*/api/events/17/waitlist', async () => {
        await joinPending;
        isWaitlisted = true;
        return HttpResponse.json({
          data: {
            ...fullSnapshot,
            registrationStatus: 'WAITLISTED',
            registeredAt: '2026-10-01T10:00:00.000Z',
            waitlistPosition: 1,
            waitlistCount: 4,
          },
        }, { status: 201 });
      }),
    );

    renderPanel();
    const join = await screen.findByRole('button', { name: 'Join waitlist' });
    await userEvent.setup().click(join);
    expect(join).toBeDisabled();
    releaseJoin();
    expect(await screen.findByText(/You are on the waitlist at position 1/)).toBeVisible();
    expect(screen.getByText(/not a guarantee of when you will be admitted/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Leave waitlist' })).toBeEnabled(),
    );
  });

  it('shows the participant registration history with event details and distinct statuses', async () => {
    server.use(
      http.get('*/api/me/registrations', () => HttpResponse.json({
        data: [
          {
            id: 21,
            eventId: 17,
            eventName: event.name,
            eventDate: event.date,
            eventFormat: event.format,
            registrationStatus: 'CONFIRMED',
            registeredAt: '2026-10-01T10:00:00.000Z',
            cancelledAt: null,
            waitlistPosition: null,
          },
          {
            id: 22,
            eventId: 18,
            eventName: 'Portland Open',
            eventDate: '2099-12-19',
            eventFormat: 'Tournament',
            registrationStatus: 'CANCELLED',
            registeredAt: '2026-10-02T10:00:00.000Z',
            cancelledAt: '2026-10-03T10:00:00.000Z',
            waitlistPosition: null,
          },
          {
            id: 23,
            eventId: 19,
            eventName: 'Tacoma Community Cup',
            eventDate: '2099-12-21',
            eventFormat: 'Casual',
            registrationStatus: 'WAITLISTED',
            registeredAt: '2026-10-04T10:00:00.000Z',
            cancelledAt: null,
            waitlistPosition: 3,
          },
        ],
      })),
      http.get('*/api/me/events/:eventId/attendance', ({ params }) => HttpResponse.json({
        data: {
          eventId: Number(params.eventId),
          registrationId: 21,
          registrationStatus: 'CONFIRMED',
          attendanceStatus: 'NOT_CHECKED_IN',
          attendancePeriod: 'INITIAL',
          checkInDeadline: '2099-12-19T10:00:00.000Z',
          checkedInAt: null,
        },
      })),
    );

    render(
      <MemoryRouter>
        <ParticipantRegistrations />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: event.name })).toBeVisible();
    expect(screen.getByText('Confirmed')).toBeVisible();
    expect(screen.getByText('Cancelled')).toBeVisible();
    expect(screen.getByText('Waitlisted')).toBeVisible();
    expect(screen.getByText('3 (may change as the queue changes)')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Portland Open' })).toHaveAttribute('href', '/events/18');
    expect(screen.getByText('Tournament')).toBeVisible();
  });
});
