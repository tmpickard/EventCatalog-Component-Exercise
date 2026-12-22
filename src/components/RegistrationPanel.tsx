import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { ApiEvent } from '../types/event';
import { ApiError } from '../api/apiClient';
import {
  cancelEventRegistration,
  joinEventWaitlist,
  leaveEventWaitlist,
  notifyRegistrationsMutated,
  registerForEvent,
} from '../api/registrationApi';
import useAuth from '../auth/useAuth';
import useEventRegistration from '../hooks/useEventRegistration';
import SupportReference from './SupportReference';

interface RegistrationPanelProps {
  event: ApiEvent;
  onAvailabilityMayHaveChanged: () => void;
}

export default function RegistrationPanel({
  event,
  onAvailabilityMayHaveChanged,
}: RegistrationPanelProps) {
  const { state: authState } = useAuth();
  const location = useLocation();
  const isAuthenticated = authState.status === 'authenticated';
  const registration = useEventRegistration(event.id, isAuthenticated);
  const [pending, setPending] = useState(false);
  const [operationError, setOperationError] = useState<ApiError | null>(null);
  const [operationMessage, setOperationMessage] = useState('');
  const [supportRequestId, setSupportRequestId] = useState<string | undefined>();
  const snapshot = registration.status === 'success' ? registration.snapshot : null;
  const availableSpots = snapshot?.availableSpots ?? event.capacity - event.registered;
  const isRefreshing =
    registration.status === 'success' &&
    (registration.refreshing || registration.refreshError !== undefined);
  const availabilityUncertain =
    isRefreshing ||
    (isAuthenticated && registration.status !== 'success');
  const registrationOpen = event.lifecycleStatus === undefined ||
    event.lifecycleStatus === 'REGISTRATION_OPEN';

  async function submitRegistration(
    operation: 'register' | 'cancel' | 'join-waitlist' | 'leave-waitlist',
  ) {
    if (pending) return;
    setPending(true);
    setOperationError(null);
    setSupportRequestId(undefined);
    setOperationMessage('');
    try {
      const updated = operation === 'register'
        ? await registerForEvent(event.id)
        : operation === 'cancel'
          ? await cancelEventRegistration(event.id)
          : operation === 'join-waitlist'
            ? await joinEventWaitlist(event.id)
            : await leaveEventWaitlist(event.id);
      registration.acceptSnapshot(updated);
      setOperationMessage(
        operation === 'register'
          ? 'Your registration is confirmed.'
          : operation === 'cancel'
            ? 'Your registration is cancelled.'
            : operation === 'join-waitlist'
              ? 'You joined the waitlist.'
              : 'You left the waitlist.',
      );
      notifyRegistrationsMutated(event.id);
      onAvailabilityMayHaveChanged();
    } catch (error: unknown) {
      const apiError = error instanceof ApiError
        ? error
        : new ApiError('Unable to update your registration. Please try again.', 'server');
      setOperationError(apiError);
      setSupportRequestId(apiError.requestId);
      if (apiError.kind === 'conflict') {
        notifyRegistrationsMutated(event.id);
        onAvailabilityMayHaveChanged();
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="registration-panel"
      aria-labelledby="registration-heading"
      aria-busy={pending || isRefreshing}
    >
      <h2 id="registration-heading">Event registration</h2>
      <p aria-live="polite" aria-atomic="true">
        Available spots:{' '}
        {availabilityUncertain
          ? isRefreshing ? 'Updating availability…' : 'Checking availability…'
          : availableSpots}
      </p>
      {!registrationOpen && (
        <p role="status">
          Registration is not open. Event status: {event.lifecycleStatus?.replaceAll('_', ' ')}.
        </p>
      )}

      {authState.status === 'initializing' && (
        <p role="status">Checking your sign-in status…</p>
      )}
      {authState.status === 'anonymous' && (
        <p>
          <Link to="/login" state={{ from: location.pathname }}>
            Log in to register or join the waitlist for this event
          </Link>
        </p>
      )}
      {authState.status === 'error' && (
        <p role="alert">Your sign-in status could not be verified. Please reload and try again.</p>
      )}

      {isAuthenticated && registration.status === 'loading' && (
        <p role="status">Loading your registration status…</p>
      )}
      {isAuthenticated && registration.status === 'error' && (
        <div role="alert">
          <p>{registration.error.message}</p>
          <SupportReference requestId={registration.error.requestId} />
          <button type="button" onClick={registration.refresh}>Retry status check</button>
        </div>
      )}
      {isRefreshing && <p role="status">Refreshing confirmed event availability…</p>}
      {registration.status === 'success' && registration.refreshError && (
        <p role="alert">Availability could not be refreshed. The displayed count may be outdated.</p>
      )}
      {availableSpots === 0 && !isRefreshing && (
        <p role="status">This event is full.</p>
      )}
      {snapshot?.registrationStatus === 'CONFIRMED' && (
        <p role="status">Your registration is confirmed.</p>
      )}
      {snapshot?.registrationStatus === 'CANCELLED' && (
        <p role="status">Your previous registration was cancelled.</p>
      )}
      {snapshot?.registrationStatus === 'WAITLISTED' && (
        <div role="status" aria-live="polite">
          <p>
            You are on the waitlist at position {snapshot.waitlistPosition}.
            There are {snapshot.waitlistCount} participants currently waiting.
          </p>
          <p>Queue positions are current information, not a guarantee of when you will be admitted.</p>
        </div>
      )}
      {operationMessage && <p role="status">{operationMessage}</p>}
      {operationError && (
        <div role="alert">
          <p>{operationError.message}</p>
          <SupportReference requestId={supportRequestId} />
        </div>
      )}

      {isAuthenticated && registration.status === 'success' &&
        snapshot?.registrationStatus === 'CONFIRMED' && (
          <button
            type="button"
            disabled={pending || availabilityUncertain}
            onClick={() => void submitRegistration('cancel')}
          >
            {pending ? 'Cancelling registration…' : 'Cancel registration'}
          </button>
        )}
      {isAuthenticated && registration.status === 'success' &&
        snapshot?.registrationStatus === 'WAITLISTED' && (
          <button
            type="button"
            disabled={pending || availabilityUncertain}
            onClick={() => void submitRegistration('leave-waitlist')}
          >
            {pending ? 'Leaving waitlist…' : 'Leave waitlist'}
          </button>
        )}
      {isAuthenticated && registration.status === 'success' &&
        snapshot?.registrationStatus !== 'CONFIRMED' &&
        snapshot?.registrationStatus !== 'WAITLISTED' && registrationOpen && availableSpots > 0 && (
          <button
            type="button"
            disabled={pending || availabilityUncertain || availableSpots === 0}
            onClick={() => void submitRegistration('register')}
          >
            {pending ? 'Registering…' : 'Register for event'}
          </button>
        )}
      {isAuthenticated && registration.status === 'success' &&
        snapshot?.registrationStatus !== 'CONFIRMED' &&
        snapshot?.registrationStatus !== 'WAITLISTED' && registrationOpen && availableSpots === 0 && (
          <button
            type="button"
            disabled={pending || availabilityUncertain}
            onClick={() => void submitRegistration('join-waitlist')}
          >
            {pending ? 'Joining waitlist…' : 'Join waitlist'}
          </button>
        )}
      {pending && (
        <p role="status" aria-live="polite">
          {snapshot?.registrationStatus === 'CONFIRMED'
            ? 'Cancelling your registration…'
            : snapshot?.registrationStatus === 'WAITLISTED'
              ? 'Updating your waitlist membership…'
              : 'Submitting your participation request…'}
        </p>
      )}
    </section>
  );
}