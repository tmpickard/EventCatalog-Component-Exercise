import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/apiClient';
import { getEvent, isApiEventData } from '../api/eventApi';
import type { ApiEvent } from '../types/event';

type EventState =
  | { status: 'error'; eventId: number; error: ApiError; requestNumber: number }
  | { status: 'success'; eventId: number; event: ApiEvent; requestNumber: number };

type UseEventState =
  | { status: 'invalid'; refresh: () => void }
  | { status: 'loading'; eventId: number; refresh: () => void }
  | { status: 'error'; eventId: number; error: ApiError; refresh: () => void }
  | {
      status: 'success';
      eventId: number;
      event: ApiEvent;
      refreshing: boolean;
      refresh: () => void;
    };

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError('Unable to load this event. Please try again.', 'server');
}

export default function useEvent(eventId: number | null): UseEventState {
  const [requestNumber, setRequestNumber] = useState(0);
  const [state, setState] = useState<EventState | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (eventId === null) {
      return;
    }

    const controller = new AbortController();
    const requestId = ++requestIdRef.current;

    void getEvent(eventId, controller.signal).then(
      (event) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setState({ status: 'success', eventId, event, requestNumber });
      },
      (error: unknown) => {
        if (
          controller.signal.aborted ||
          requestIdRef.current !== requestId ||
          (error instanceof ApiError && error.kind === 'cancelled')
        ) {
          return;
        }
        setState({
          status: 'error',
          eventId,
          error: asApiError(error),
          requestNumber,
        });
      },
    );

    return () => controller.abort();
  }, [eventId, requestNumber]);

  const refresh = useCallback(() => {
    setRequestNumber((number) => number + 1);
  }, []);

  useEffect(() => {
    const refreshAfterMutation = (mutationEvent: Event) => {
      if (!(mutationEvent instanceof CustomEvent) || !isApiEventData(mutationEvent.detail) ||
        mutationEvent.detail.id !== eventId) return;
      requestIdRef.current += 1;
      setState({
        status: 'success',
        eventId,
        event: mutationEvent.detail,
        requestNumber,
      });
    };
    const refreshAfterRegistrationChange = (mutationEvent: Event) => {
      if (
        !(mutationEvent instanceof CustomEvent) ||
        typeof mutationEvent.detail !== 'object' ||
        mutationEvent.detail === null ||
        !('eventId' in mutationEvent.detail) ||
        mutationEvent.detail.eventId !== eventId
      ) return;
      requestIdRef.current += 1;
      setRequestNumber((number) => number + 1);
    };
    window.addEventListener('events:mutated', refreshAfterMutation);
    window.addEventListener('registrations:mutated', refreshAfterRegistrationChange);
    return () => {
      window.removeEventListener('events:mutated', refreshAfterMutation);
      window.removeEventListener('registrations:mutated', refreshAfterRegistrationChange);
    };
  }, [eventId, requestNumber]);

  if (eventId === null) {
    return { status: 'invalid', refresh } as const;
  }


  if (
    state === null ||
    state.eventId !== eventId
  ) {
    return { status: 'loading', eventId, refresh } as const;
  }

  if (state.status === 'success' && state.requestNumber !== requestNumber) {
    return { status: 'success', eventId, event: state.event, refreshing: true, refresh } as const;
  }

  return state.status === 'success'
    ? { status: 'success', eventId, event: state.event, refreshing: false, refresh }
    : { status: 'error', eventId, error: state.error, refresh };
}
