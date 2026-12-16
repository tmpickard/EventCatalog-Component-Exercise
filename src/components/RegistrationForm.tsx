import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useAuth from '../auth/useAuth';
import { ApiError } from '../api/apiClient';
import SupportReference from './SupportReference';

export default function RegistrationForm() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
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
    if (password !== confirmation) {
      setFieldError('Passwords do not match.');
      return;
    }
    if (displayName.trim().length < 2 || displayName.trim().length > 60) {
      setFieldError('Display name must be between 2 and 60 characters.');
      return;
    }
    if (password.length < 12 || password.length > 128) {
      setFieldError('Password must be between 12 and 128 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.trim().length > 254) {
      setFieldError('Enter a valid email address.');
      return;
    }

    setPending(true);
    try {
      await register(email.trim(), displayName.trim(), password);
      navigate('/login', { replace: true, state: { registrationComplete: true } });
    } catch (error: unknown) {
      setSupportRequestId(error instanceof ApiError ? error.requestId : undefined);
      setRequestError(error instanceof Error ? error.message : 'Unable to register. Please try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="auth-page">
      <h1>Create an account</h1>
      <form onSubmit={submit} noValidate>
        <div className="auth-field">
          <label htmlFor="register-email">Email address</label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={Boolean(fieldError && fieldError.includes('email'))}
            aria-describedby={fieldError.includes('email') ? 'registration-error' : undefined}
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="register-display-name">Display name</label>
          <input
            id="register-display-name"
            name="displayName"
            type="text"
            autoComplete="nickname"
            required
            aria-invalid={Boolean(fieldError && fieldError.includes('Display name'))}
            aria-describedby={fieldError.includes('Display name') ? 'registration-error' : undefined}
            value={displayName}
            onChange={(event) => setDisplayName(event.currentTarget.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="register-password">Password</label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            aria-invalid={Boolean(fieldError && fieldError.includes('Password'))}
            aria-describedby={fieldError.includes('Password') ? 'registration-error' : undefined}
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="register-confirmation">Confirm password</label>
          <input
            id="register-confirmation"
            name="passwordConfirmation"
            type="password"
            autoComplete="new-password"
            required
            aria-invalid={fieldError === 'Passwords do not match.'}
            aria-describedby={fieldError === 'Passwords do not match.' ? 'registration-error' : undefined}
            value={confirmation}
            onChange={(event) => setConfirmation(event.currentTarget.value)}
          />
        </div>
        {fieldError && <p id="registration-error" className="auth-error" role="alert">{fieldError}</p>}
        {requestError && <p className="auth-error" role="alert">{requestError}</p>}
        <SupportReference requestId={supportRequestId} />
        <button type="submit" disabled={pending}>
          {pending ? 'Creating account...' : 'Create account'}
        </button>
      </form>
      <p>Already registered? <Link to="/login">Log in</Link></p>
    </section>
  );
}
