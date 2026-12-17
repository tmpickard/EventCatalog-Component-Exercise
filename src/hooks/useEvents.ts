import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type ApiErrorKind } from '../api/apiClient';
import { getEvents, isApiEventData } from '../api/eventApi';
import type { ApiEvent } from '../types/event';

type EventsState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | {
      status: 'success';
      events: ApiEvent[];
      refreshStatus: 'idle' | 'refreshing' | 'error';
      refreshError?: ApiError;
    };

type CompletedEventsState =
  | { status: 'error'; error: ApiError; requestNumber: number }
  | {
      status: 'success';
      events: ApiEvent[];
      refreshStatus: 'idle' | 'error';
      refreshError?: ApiError;
      requestNumber: number;
    };

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError('Unable to load events. Please try again.', 'server');
}

function withoutRequestNumber(state: CompletedEventsState): EventsState {
  if (state.status === 'error') {
    return { status: 'error', error: state.error };
  }
  return {
    status: 'success',
    events: state.events,
    refreshStatus: state.refreshStatus,
    refreshError: state.refreshError,
  };
}

export function getErrorMessage(kind: ApiErrorKind): string {
  switch (kind) {
    case 'invalid_request':
      return 'The request contains invalid information.';
    case 'conflict':
      return 'The request conflicts with an existing resource.';
    case 'not_found':
      return 'The requested event could not be found.';
    case 'unavailable':
      return 'The event service is temporarily unavailable. Please try again.';
    case 'network':
      return 'Unable to connect to the event service. Check your connection and try again.';
    case 'invalid_response':
      return 'The event service returned an invalid response. Please try again.';
    case 'unauthorized':
      return 'Authentication is required.';
    case 'forbidden':
      return 'You do not have permission to perform this action.';
    case 'server':
      return 'The event service encountered an error. Please try again.';
    case 'cancelled':
      return 'The request was cancelled.';
  }
}

export default function useEvents() {
  const [requestNumber, setRequestNumber] = useState(0);
  const [state, setState] = useState<CompletedEventsState | null>(null);
  const [completedRequestNumber, setCompletedRequestNumber] = useState(-1);
  const requestIdRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const requestId = ++requestIdRef.current;

    void getEvents(controller.signal).then(
      (events) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setState({
          status: 'success',
          events,
          refreshStatus: 'idle',
          requestNumber,
        });
        setCompletedRequestNumber(requestNumber);
      },
      (error: unknown) => {
        if (
          controller.signal.aborted ||
          requestIdRef.current !== requestId ||
          (error instanceof ApiError && error.kind === 'cancelled')
        ) {
          return;
        }
        const apiError = asApiError(error);
        setState((current) =>
          current !== null && current.status === 'success'
            ? {
                ...current,
                refreshStatus: 'error',
                refreshError: apiError,
                requestNumber,
              }
            : { status: 'error', error: apiError, requestNumber },
        );
        setCompletedRequestNumber(requestNumber);
      },
    );

    return () => controller.abort();
  }, [requestNumber]);

  useEffect(() => {
    const refreshAfterMutation = (event: Event) => {
      requestIdRef.current += 1;
      const confirmedEvent =
        event instanceof CustomEvent && isApiEventData(event.detail)
          ? event.detail
          : undefined;
      if (confirmedEvent !== undefined) {
        setState((current) => {
          if (current?.status !== 'success') return current;
          const exists = current.events.some((item) => item.id === confirmedEvent.id);
          return {
            ...current,
            events: exists
              ? current.events.map((item) => item.id === confirmedEvent.id ? confirmedEvent : item)
              : [...current.events, confirmedEvent],
            refreshStatus: 'idle',
            refreshError: undefined,
          };
        });
      }
      setRequestNumber((number) => number + 1);
    };
    window.addEventListener('events:mutated', refreshAfterMutation);
    window.addEventListener('registrations:mutated', refreshAfterMutation);
    return () => {
      window.removeEventListener('events:mutated', refreshAfterMutation);
      window.removeEventListener('registrations:mutated', refreshAfterMutation);
    };
  }, []);

  const refresh = useCallback(() => {
    setRequestNumber((number) => number + 1);
  }, []);

  let visibleState: EventsState;
  if (completedRequestNumber !== requestNumber) {
    visibleState =
      state?.status === 'success'
        ? { ...state, refreshStatus: 'refreshing', refreshError: undefined }
        : { status: 'loading' };
  } else if (state === null) {
    visibleState = { status: 'loading' };
  } else {
    visibleState = withoutRequestNumber(state);
  }

  return { ...visibleState, refresh };
}
