import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/apiClient';
import { getMyRegistrations } from '../api/registrationApi';
import type { ParticipantRegistration } from '../types/registration';

type RegistrationListState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | {
      status: 'success';
      registrations: ParticipantRegistration[];
      refreshing: boolean;
      refreshError?: ApiError;
    };

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError('Unable to load your registrations. Please try again.', 'server');
}

export default function useMyRegistrations() {
  const [requestNumber, setRequestNumber] = useState(0);
  const [state, setState] = useState<RegistrationListState>({ status: 'loading' });
  const requestId = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const currentRequest = ++requestId.current;
    void getMyRegistrations(controller.signal).then(
      (registrations) => {
        if (controller.signal.aborted || currentRequest !== requestId.current) return;
        setState({ status: 'success', registrations, refreshing: false });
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
  }, [requestNumber]);

  useEffect(() => {
    const refreshAfterRegistrationChange = () => {
      requestId.current += 1;
      setState((current) => current.status === 'success'
        ? { ...current, refreshing: true, refreshError: undefined }
        : current);
      setRequestNumber((number) => number + 1);
    };
    const refreshAfterEventChange = () => {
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
  }, []);

  const refresh = useCallback(() => {
    setState((current) => current.status === 'success'
      ? { ...current, refreshing: true, refreshError: undefined }
      : { status: 'loading' });
    setRequestNumber((number) => number + 1);
  }, []);

  return { ...state, refresh };
}