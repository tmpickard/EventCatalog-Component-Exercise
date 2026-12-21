import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/apiClient';
import { getOrganizerEvents, isApiEventData } from '../api/eventApi';
import type { ApiEvent } from '../types/event';

type OrganizerEventsState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | {
      status: 'success';
      events: ApiEvent[];
      refreshing: boolean;
      refreshError?: ApiError;
    };

export default function useOrganizerEvents(organizerId: string | null) {
  const [requestNumber, setRequestNumber] = useState(0);
  const [state, setState] = useState<OrganizerEventsState>({ status: 'loading' });
  const requestId = useRef(0);

  useEffect(() => {
    if (organizerId === null) return;
    const controller = new AbortController();
    const currentRequest = ++requestId.current;
    void getOrganizerEvents(controller.signal).then(
      (events) => {
        if (controller.signal.aborted || currentRequest !== requestId.current) return;
        setState({ status: 'success', events, refreshing: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted || currentRequest !== requestId.current) return;
        const apiError = error instanceof ApiError
          ? error
          : new ApiError('Unable to load your events. Please try again.', 'server');
        setState((current) => current.status === 'success'
          ? { ...current, refreshing: false, refreshError: apiError }
          : { status: 'error', error: apiError });
      },
    );
    return () => controller.abort();
  }, [organizerId, requestNumber]);

  useEffect(() => {
    const refreshAfterMutation = (event: Event) => {
      requestId.current += 1;
      const confirmedEvent =
        event instanceof CustomEvent && isApiEventData(event.detail)
          ? event.detail
          : undefined;
      if (confirmedEvent !== undefined) {
        setState((current) => {
          if (current.status !== 'success') return current;
          if (confirmedEvent.organizerId !== organizerId) return current;
          const exists = current.events.some((item) => item.id === confirmedEvent.id);
          return {
            ...current,
            events: exists
              ? current.events.map((item) => item.id === confirmedEvent.id
                ? {
                    ...confirmedEvent,
                    waitlistCount: confirmedEvent.waitlistCount ?? item.waitlistCount,
                  }
                : item)
              : [...current.events, confirmedEvent],
            refreshing: true,
            refreshError: undefined,
          };
        });
      }
      setRequestNumber((number) => number + 1);
    };
    const refreshAfterRegistrationChange = () => {
      requestId.current += 1;
      setState((current) => current.status === 'success'
        ? { ...current, refreshing: true, refreshError: undefined }
        : current);
      setRequestNumber((number) => number + 1);
    };
    window.addEventListener('events:mutated', refreshAfterMutation);
    window.addEventListener('registrations:mutated', refreshAfterRegistrationChange);
    return () => {
      window.removeEventListener('events:mutated', refreshAfterMutation);
      window.removeEventListener('registrations:mutated', refreshAfterRegistrationChange);
    };
  }, [organizerId]);

  const refresh = useCallback(() => {
    setState((current) => current.status === 'success'
      ? { ...current, refreshing: true, refreshError: undefined }
      : { status: 'loading' });
    setRequestNumber((number) => number + 1);
  }, []);

  return { ...state, refresh };
}

