import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from '../api/apiClient';
import * as authApi from '../api/authApi';
import { AuthContext } from './AuthContext';
import type { AuthState } from './AuthContext';

const authChannelName = 'event-catalog-auth';

type AuthAction =
  | { type: 'initializing' }
  | { type: 'anonymous' }
  | { type: 'authenticated'; user: NonNullable<Extract<AuthState, { status: 'authenticated' }>['user']> }
  | { type: 'error'; error: string };

function authReducer(_state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'initializing':
      return { status: 'initializing' };
    case 'anonymous':
      return { status: 'anonymous' };
    case 'authenticated':
      return { status: 'authenticated', user: action.user };
    case 'error':
      return { status: 'error', error: action.error };
  }
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Invalid email or password.';
    if (error.status === 409) return 'An account with this email address already exists.';
    if (error.status === 503) return 'Authentication is temporarily unavailable. Please try again.';
    if (error.kind === 'network') return 'Unable to connect. Check your connection and try again.';
    return error.message;
  }
  return 'An unexpected authentication error occurred. Please try again.';
}

export default function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, { status: 'initializing' });
  const requestSequence = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const verify = useCallback(async (showInitializing: boolean) => {
    const sequence = ++requestSequence.current;
    if (showInitializing) dispatch({ type: 'initializing' });
    try {
      const user = await authApi.getCurrentUser();
      if (requestSequence.current === sequence) {
        dispatch({ type: 'authenticated', user });
      }
    } catch (error: unknown) {
      if (requestSequence.current !== sequence) return;
      if (error instanceof ApiError && error.status === 401) {
        dispatch({ type: 'anonymous' });
      } else {
        dispatch({ type: 'error', error: messageFor(error) });
      }
    }
  }, []);
  const verifySession = useCallback(() => verify(true), [verify]);
  const invalidateAuthentication = useCallback(() => {
    requestSequence.current += 1;
    dispatch({ type: 'anonymous' });
  }, []);

  useEffect(() => {
    void verify(false);
    window.addEventListener('auth:unauthorized', invalidateAuthentication);

    let channel: BroadcastChannel | undefined;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(authChannelName);
      channelRef.current = channel;
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (
          typeof event.data === 'object' &&
          event.data !== null &&
          'type' in event.data &&
          (event.data.type === 'login' || event.data.type === 'logout')
        ) {
          void verifySession();
        }
      };
    }

    return () => {
      window.removeEventListener('auth:unauthorized', invalidateAuthentication);
      channel?.close();
      channelRef.current = null;
    };
  }, [invalidateAuthentication, verify, verifySession]);

  const login = useCallback(async (email: string, password: string) => {
    const sequence = ++requestSequence.current;
    const user = await authApi.login({ email, password });
    if (requestSequence.current === sequence) {
      dispatch({ type: 'authenticated', user });
      channelRef.current?.postMessage({ type: 'login' });
    }
  }, []);

  const register = useCallback(async (
    email: string,
    displayName: string,
    password: string,
  ) => {
    await authApi.register({ email, displayName, password });
  }, []);

  const logout = useCallback(async () => {
    const sequence = ++requestSequence.current;
    await authApi.logout();
    if (requestSequence.current === sequence) {
      dispatch({ type: 'anonymous' });
      channelRef.current?.postMessage({ type: 'logout' });
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{ state, login, register, logout, verifySession }}
    >
      {children}
    </AuthContext.Provider>
  );
}
