import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/apiClient';
import useAuth from '../auth/useAuth';
import SupportReference from './SupportReference';

interface LoginLocationState {
  from?: unknown;
  registrationComplete?: boolean;
}

function safeInternalDestination(value: unknown): string {
  if (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\')
  ) {
    return value;
  }
  return '/organizer/dashboard';
}

export default function LoginForm() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state as LoginLocationState | null;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [pending, setPending] = useState(false);
  const [supportRequestId, setSupportRequestId] = useState<string | undefined>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setFieldError('');
    setRequestError('');
    setSupportRequestId(undefined);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.trim().length > 254) {
      setFieldError('Enter a valid email address.');
      return;
    }
    if (password.length < 12 || password.length > 128) {
      setFieldError('Password must be between 12 and 128 characters.');
      return;
    }
    setPending(true);
    try {
      await login(email.trim(), password);
      navigate(safeInternalDestination(locationState?.from), { replace: true });
    } catch (requestError: unknown) {
      setSupportRequestId(
        requestError instanceof ApiError ? requestError.requestId : undefined,
      );
      setRequestError(
        requestError instanceof ApiError && requestError.status === 401
          ? 'Invalid email or password.'
          : requestError instanceof Error
            ? requestError.message
            : 'Unable to sign in. Please try again.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="auth-page">
      <h1>Log in</h1>
      {locationState?.registrationComplete && (
        <p role="status">Your account is ready. Please log in.</p>
      )}
      <form onSubmit={submit} noValidate>
        <div className="auth-field">
          <label htmlFor="login-email">Email address</label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={fieldError.includes('email')}
            aria-describedby={fieldError.includes('email') ? 'login-field-error' : undefined}
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="login-password">Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={fieldError.includes('Password')}
            aria-describedby={fieldError.includes('Password') ? 'login-field-error' : undefined}
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </div>
        {fieldError && <p id="login-field-error" className="auth-error" role="alert">{fieldError}</p>}
        {requestError && <p className="auth-error" role="alert">{requestError}</p>}
        <SupportReference requestId={supportRequestId} />
        <button type="submit" disabled={pending}>
          {pending ? 'Logging in...' : 'Log in'}
        </button>
      </form>
      <p>Need an account? <Link to="/register">Register</Link></p>
    </section>
  );
}
