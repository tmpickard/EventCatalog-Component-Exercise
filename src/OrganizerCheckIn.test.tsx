// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import OrganizerCheckInPage from './pages/OrganizerCheckInPage';

const summary = {
  eventId: 17,
  lifecycleStatus: 'CHECK_IN_OPEN',
  capacity: 5,
  confirmedParticipants: 1,
  checkedInParticipants: 0,
  noShowParticipants: 0,
  awaitingCheckIn: 1,
  availableSpots: 4,
  initialFinalized: false,
  replacementFinalized: false,
};
const participant = {
  registrationId: 204,
  participantId: 'participant-identifier',
  participantName: 'Alex Player',
  registrationStatus: 'CONFIRMED',
  attendanceStatus: 'NOT_CHECKED_IN',
  attendancePeriod: 'INITIAL',
  checkInDeadline: '2099-12-19T10:00:00.000Z',
  checkedInAt: null,
};
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/organizer/events/17/check-in']}>
      <Routes>
        <Route path="/organizer/events/:eventId/check-in" element={<OrganizerCheckInPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('organizer attendance dashboard', () => {
  it('searches and filters the roster, updates an individual check-in without reloading the roster', async () => {
    let rosterReads = 0;
    server.use(
      http.get('*/api/events/17/attendance', () => HttpResponse.json({ data: summary })),
      http.get('*/api/events/17/participants', () => {
        rosterReads += 1;
        return HttpResponse.json({ data: [participant] });
      }),
      http.put('*/api/events/17/participants/204/check-in', () => HttpResponse.json({
        data: {
          eventId: 17,
          registrationId: 204,
          registrationStatus: 'CONFIRMED',
          attendanceStatus: 'CHECKED_IN',
          checkedInAt: '2099-12-19T09:30:00.000Z',
        },
      })),
    );
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Alex Player' })).toBeVisible();
    await user.type(screen.getByRole('searchbox', { name: 'Search participants' }), 'Alex');
    await user.selectOptions(screen.getByLabelText('Attendance status'), 'CHECKED_IN');
    expect(screen.getByText('No participants match this search and status filter.')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Attendance status'), 'NOT_CHECKED_IN');
    await user.click(screen.getByRole('button', { name: 'Verify check-in' }));

    await user.selectOptions(screen.getByLabelText('Attendance status'), 'CHECKED_IN');
    await waitFor(() => expect(screen.getByText('Attendance: CHECKED IN')).toBeVisible());
    expect(screen.queryByRole('button', { name: 'Verify check-in' })).not.toBeInTheDocument();
    expect(rosterReads).toBe(1);
  });

  it('requires explicit confirmation before finalizing a window', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let finalizationRequests = 0;
    server.use(
      http.get('*/api/events/17/attendance', () => HttpResponse.json({ data: summary })),
      http.get('*/api/events/17/participants', () => HttpResponse.json({ data: [participant] })),
      http.post('*/api/events/17/check-in/finalize', () => {
        finalizationRequests += 1;
        return HttpResponse.json({ data: { phase: 'INITIAL' } });
      }),
    );
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Finalize attendance window' }));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('Up to 1 participants who have not checked in may forfeit their positions.'),
    );
    expect(finalizationRequests).toBe(0);
  });
});
