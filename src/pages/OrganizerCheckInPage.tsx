import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  finalizeCheckIn,
  getAttendanceParticipants,
  getAttendanceSummary,
  transitionEvent,
  verifyCheckIn,
} from '../api/attendanceApi';
import type {
  AttendanceParticipant,
  AttendanceStatus,
  AttendanceSummary,
  LifecycleStatus,
} from '../api/attendanceApi';
import { ApiError } from '../api/apiClient';
import SupportReference from '../components/SupportReference';

const nextLifecycleState: Partial<Record<LifecycleStatus, LifecycleStatus>> = {
  DRAFT: 'REGISTRATION_OPEN',
  REGISTRATION_OPEN: 'REGISTRATION_CLOSED',
  REGISTRATION_CLOSED: 'CHECK_IN_OPEN',
  CHECK_IN_OPEN: 'CHECK_IN_CLOSED',
  CHECK_IN_CLOSED: 'IN_PROGRESS',
  IN_PROGRESS: 'COMPLETED',
};

const lifecycleLabels: Record<LifecycleStatus, string> = {
  DRAFT: 'Draft',
  REGISTRATION_OPEN: 'Registration open',
  REGISTRATION_CLOSED: 'Registration closed',
  CHECK_IN_OPEN: 'Check-in open',
  CHECK_IN_CLOSED: 'Check-in closed',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

function message(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'The attendance request failed. Please try again.';
}

function pageError(error: unknown): { message: string; requestId?: string } {
  return {
    message: message(error),
    ...(error instanceof ApiError && error.requestId !== undefined
      ? { requestId: error.requestId }
      : {}),
  };
}

function fetchAttendance(eventId: number, signal?: AbortSignal) {
  return Promise.all([
    getAttendanceSummary(eventId, signal),
    getAttendanceParticipants(eventId, signal),
  ]);
}

export default function OrganizerCheckInPage() {
  const { eventId: eventParam } = useParams();
  const eventId = Number(eventParam);
  const validEventId = Number.isSafeInteger(eventId) && eventId > 0;
  const [summary, setSummary] = useState<AttendanceSummary | null>(null);
  const [participants, setParticipants] = useState<AttendanceParticipant[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AttendanceStatus>('ALL');
  const [pendingRegistrationId, setPendingRegistrationId] = useState<number | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!validEventId) return;
    try {
      const [nextSummary, nextParticipants] = await fetchAttendance(eventId, signal);
      if (signal?.aborted) return;
      setSummary(nextSummary);
      setParticipants(nextParticipants);
    } catch (reason: unknown) {
      if (signal?.aborted || (reason instanceof ApiError && reason.kind === 'cancelled')) return;
      setError(pageError(reason));
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [eventId, validEventId]);

  useEffect(() => {
    const controller = new AbortController();
    if (validEventId) {
      void fetchAttendance(eventId, controller.signal).then(
        ([nextSummary, nextParticipants]) => {
          if (controller.signal.aborted) return;
          setSummary(nextSummary);
          setParticipants(nextParticipants);
        },
        (reason: unknown) => {
          if (controller.signal.aborted ||
              (reason instanceof ApiError && reason.kind === 'cancelled')) return;
          setError(pageError(reason));
        },
      ).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }
    return () => controller.abort();
  }, [eventId, validEventId]);

  const filteredParticipants = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase();
    return participants.filter((participant) => {
      const matchesSearch = normalized === '' ||
        participant.participantName.toLocaleLowerCase().includes(normalized) ||
        participant.participantId.toLocaleLowerCase().includes(normalized) ||
        String(participant.registrationId).includes(normalized);
      return matchesSearch &&
        (statusFilter === 'ALL' || participant.attendanceStatus === statusFilter);
    });
  }, [participants, search, statusFilter]);

  async function checkIn(registrationId: number) {
    setPendingRegistrationId(registrationId);
    setNotice('');
    setError(null);
    try {
      const checkedIn = await verifyCheckIn(eventId, registrationId);
      setParticipants((current) => current.map((participant) =>
        participant.registrationId === registrationId
          ? { ...participant, attendanceStatus: 'CHECKED_IN', checkedInAt: checkedIn.checkedInAt }
          : participant));
      setSummary((current) => current === null ? current : {
        ...current,
        checkedInParticipants: current.checkedInParticipants + 1,
        awaitingCheckIn: Math.max(0, current.awaitingCheckIn - 1),
      });
      setNotice(`Checked in registration ${registrationId}.`);
    } catch (reason: unknown) {
      setError(pageError(reason));
    } finally {
      setPendingRegistrationId(null);
    }
  }

  async function finalize() {
    const count = summary?.awaitingCheckIn ?? 0;
    if (!window.confirm(
      `Finalize this attendance window? Up to ${count} participants who have not checked in may forfeit their positions.`,
    )) return;
    setFinalizing(true);
    setError(null);
    try {
      const result = await finalizeCheckIn(eventId);
      const phase = 'phase' in result && result.phase === 'REPLACEMENT' ? 'replacement' : 'initial';
      setNotice(`The ${phase} attendance window was finalized.`);
      await load();
    } catch (reason: unknown) {
      setError(pageError(reason));
    } finally {
      setFinalizing(false);
    }
  }

  async function advanceLifecycle() {
    const next = summary === null ? undefined : nextLifecycleState[summary.lifecycleStatus];
    if (next === undefined) return;
    setTransitioning(true);
    setError(null);
    try {
      await transitionEvent(eventId, next);
      setNotice(`Event status changed to ${lifecycleLabels[next]}.`);
      await load();
    } catch (reason: unknown) {
      setError({
        message: message(reason),
        ...(reason instanceof ApiError && reason.requestId !== undefined
          ? { requestId: reason.requestId }
          : {}),
      });
    } finally {
      setTransitioning(false);
    }
  }

  if (!validEventId) {
    return <section role="alert"><h1>Invalid event</h1><p>The event ID is invalid.</p></section>;
  }
  if (loading) {
    return <section aria-busy="true"><h1 tabIndex={-1}>Organizer check-in</h1><p role="status">Loading attendance roster...</p></section>;
  }
  if (summary === null) {
    return (
      <section className="request-state" role="alert">
        <h1 tabIndex={-1}>Unable to load attendance</h1>
        <p>{error?.message ?? 'Attendance information is unavailable.'}</p>
        {error?.requestId && <SupportReference requestId={error.requestId} />}
        <button type="button" onClick={() => {
          setLoading(true);
          setError(null);
          void load();
        }}>Retry</button>
      </section>
    );
  }

  const nextStatus = nextLifecycleState[summary.lifecycleStatus];
  return (
    <section className="organizer-check-in">
      <p><Link to="/organizer/dashboard">Organizer dashboard</Link></p>
      <h1 tabIndex={-1}>Check-in roster</h1>
      {error && <div role="alert"><p>{error.message}</p>{error.requestId && <SupportReference requestId={error.requestId} />}</div>}
      {notice && <p role="status">{notice}</p>}
      <section aria-label="Attendance totals" className="organizer-statistics">
        <div><h2>Confirmed</h2><p>{summary.confirmedParticipants} / {summary.capacity}</p></div>
        <div><h2>Checked in</h2><p>{summary.checkedInParticipants}</p></div>
        <div><h2>Awaiting check-in</h2><p>{summary.awaitingCheckIn}</p></div>
        <div><h2>Available positions</h2><p>{summary.availableSpots}</p></div>
      </section>
      <p>Event status: <strong>{lifecycleLabels[summary.lifecycleStatus]}</strong></p>
      <div className="event-toolbar">
        <label>
          Search participants
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Name, participant ID, or registration ID"
          />
        </label>
        <label>
          Attendance status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.currentTarget.value as typeof statusFilter)}>
            <option value="ALL">All statuses</option>
            <option value="NOT_CHECKED_IN">Not checked in</option>
            <option value="CHECKED_IN">Checked in</option>
            <option value="NO_SHOW">No-show</option>
            <option value="EXCUSED">Excused</option>
          </select>
        </label>
        <button type="button" disabled={refreshing} onClick={() => {
          setRefreshing(true);
          setError(null);
          void load();
        }}>{refreshing ? 'Refreshing...' : 'Refresh roster'}</button>
      </div>
      {refreshing && <p role="status">Refreshing attendance...</p>}
      {filteredParticipants.length === 0 ? (
        <p>No participants match this search and status filter.</p>
      ) : (
        <ul className="organizer-event-list">
          {filteredParticipants.map((participant) => (
            <li key={participant.registrationId}>
              <article className="organizer-event">
                <div>
                  <h2>{participant.participantName}</h2>
                  <p>Participant ID: {participant.participantId}</p>
                  <p>Registration ID: {participant.registrationId}</p>
                  {participant.registrationStatus === 'CONFIRMED' && (
                    <p>{participant.attendancePeriod === 'REPLACEMENT' ? 'Replacement' : 'Original'} check-in deadline: {new Date(participant.checkInDeadline).toLocaleString()}</p>
                  )}
                  <p>Attendance: {participant.attendanceStatus.replaceAll('_', ' ')}</p>
                </div>
                {participant.registrationStatus === 'CONFIRMED' &&
                  participant.attendanceStatus === 'NOT_CHECKED_IN' && (
                    <button
                      type="button"
                      disabled={pendingRegistrationId !== null || summary.lifecycleStatus !== 'CHECK_IN_OPEN'}
                      onClick={() => void checkIn(participant.registrationId)}
                    >
                      {pendingRegistrationId === participant.registrationId ? 'Verifying...' : 'Verify check-in'}
                    </button>
                  )}
              </article>
            </li>
          ))}
        </ul>
      )}
      <div className="event-toolbar">
        {summary.lifecycleStatus === 'CHECK_IN_OPEN' && (
          <button type="button" disabled={finalizing} onClick={() => void finalize()}>
            {finalizing ? 'Finalizing...' : 'Finalize attendance window'}
          </button>
        )}
        {nextStatus && (
          <button type="button" disabled={transitioning} onClick={() => void advanceLifecycle()}>
            {transitioning ? 'Updating event...' : `Advance to ${lifecycleLabels[nextStatus]}`}
          </button>
        )}
      </div>
    </section>
  );
}
