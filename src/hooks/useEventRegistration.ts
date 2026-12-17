import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/apiClient';
import { getEventRegistration } from '../api/registrationApi';
import type { RegistrationSnapshot } from '../types/registration';
import { isApiEventData } from '../api/eventApi';

type RegistrationState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | {
      status: 'success';
      snapshot: RegistrationSnapshot;
      refreshing: boolean;
      refreshError?: ApiError;
    };

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError('Unable to load your registration status. Please try again.', 'server');
}

export default function useEventRegistration(
  eventId: number,
  enabled: boolean,
) {
  const [requestNumber, setRequestNumber] = useState(0);
  const [state, setState] = useState<RegistrationState>({ status: 'idle' });
  const requestId = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    const currentRequest = ++requestId.current;

    void getEventRegistration(eventId, controller.signal).then(
      (snapshot) => {
        if (controller.signal.aborted || currentRequest !== requestId.current) return;
        setState({ status: 'success', snapshot, refreshing: false });
      },
      (error: unknown) => {
        if (
          controller.signal.aborted ||
          currentRequest !== requestId.current ||
          (error instanceof ApiError && error.kind === 'cancelled')
        ) return;
        const apiError = asApiError(error);
        setState((current) => current.status === 'success'
          ? { ...current, refreshing: false, refreshError: apiError }
          : { status: 'error', error: apiError });
      },
    );
    return () => controller.abort();
  }, [enabled, eventId, requestNumber]);

  useEffect(() => {
    const refreshAfterRegistrationChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isRecord(event.detail) ||
        event.detail.eventId !== eventId) return;
      requestId.current += 1;
      setState((current) => current.status === 'success'
        ? { ...current, refreshing: true, refreshError: undefined }
        : current);
      setRequestNumber((number) => number + 1);
    };
    const refreshAfterEventChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isApiEventData(event.detail) ||
        event.detail.id !== eventId) return;
      requestId.current += 1;
      setState((current) => current.status === 'success'
        ? { ...current, refreshing: true, refreshError: undefined }
        : current);
      setRequestNumber((number) => number + 1);
    };
    window.addEventListener('registrations:mutated', refreshAfterRegistrationChange);
    window.addEventListener('events:mutated', refreshAfterEventChange);
    return () => {
      window.removeEventListener('registrations:mutated', refreshAfterRegistrationChange);
      window.removeEventListener('events:mutated', refreshAfterEventChange);
    };
  }, [eventId]);

  const refresh = useCallback(() => {
    setState((current) => current.status === 'success'
      ? { ...current, refreshing: true, refreshError: undefined }
      : { status: 'loading' });
    setRequestNumber((number) => number + 1);
  }, []);

  const acceptSnapshot = useCallback((snapshot: RegistrationSnapshot) => {
    setState({ status: 'success', snapshot, refreshing: false });
  }, []);

  return {
    ...(enabled
      ? state.status === 'idle' ? { status: 'loading' as const } : state
      : { status: 'idle' as const }),
    refresh,
    acceptSnapshot,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
