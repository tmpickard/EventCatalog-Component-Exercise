import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import useAuth from '../auth/useAuth';

export default function ProtectedRoute({ children }: { children: ReactNode }) {
  const { state, verifySession } = useAuth();
  const location = useLocation();

  if (state.status === 'initializing') {
    return <p role="status">Verifying your session...</p>;
  }
  if (state.status === 'error') {
    return (
      <section role="alert">
        <h1>Unable to verify your session</h1>
        <p>{state.error}</p>
        <button type="button" onClick={() => void verifySession()}>Try again</button>
      </section>
    );
  }
  if (state.status === 'anonymous') {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  return children;
}
