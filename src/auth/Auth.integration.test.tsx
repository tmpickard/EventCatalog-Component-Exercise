// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useContext } from 'react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import { AuthContext } from './AuthContext';
import AuthProvider from './AuthProvider';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'organizer@example.com',
  displayName: 'Seattle Organizer',
  createdAt: '2026-11-26T16:00:00.000Z',
};
const server = setupServer(
  http.get('*/api/auth/me', () =>
    HttpResponse.json({ error: { message: 'Authentication is required.' } }, { status: 401 }),
  ),
  http.get('*/api/organizer/events', () => HttpResponse.json({ data: [] })),
);

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderApp(path = '/events') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('centralized authentication flow', () => {
  it('restores a valid session on application load', async () => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ data: user })));

    renderApp('/organizer/dashboard');

    expect(await screen.findByRole('heading', { name: 'Organizer dashboard' })).toBeVisible();
    expect(screen.getByText(user.email)).toBeVisible();
    expect(screen.getAllByText(user.displayName).length).toBeGreaterThan(0);
  });

  it('establishes anonymous state when no session exists', async () => {
    renderApp('/organizer/dashboard');

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Organizer dashboard' })).not.toBeInTheDocument();
  });

  it('keeps infrastructure verification failures recoverable', async () => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({}, { status: 503 })));

    renderApp('/organizer/dashboard');

    expect(await screen.findByRole('heading', { name: 'Unable to verify your session' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('does not render protected content while verification is pending', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('*/api/auth/me', async () => {
        await pending;
        return HttpResponse.json({ data: user });
      }),
    );

    renderApp('/organizer/dashboard');

    expect(screen.getByRole('status')).toHaveTextContent('Verifying your session');
    expect(screen.queryByRole('heading', { name: 'Organizer dashboard' })).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', { name: 'Organizer dashboard' })).toBeVisible();
  });

  it('creates an account and directs the user to login', async () => {
    server.use(
      http.post('*/api/auth/register', () => HttpResponse.json({ data: user }, { status: 201 })),
    );
    const interaction = userEvent.setup();
    renderApp('/register');
    await screen.findByRole('heading', { name: 'Create an account' });

    await interaction.type(screen.getByLabelText('Email address'), user.email);
    await interaction.type(screen.getByLabelText('Display name'), user.displayName);
    await interaction.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery!');
    await interaction.type(screen.getByLabelText('Confirm password'), 'Correct-Horse-Battery!');
    await interaction.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Your account is ready');
  });

  it('associates a mismatched-password error with the confirmation field', async () => {
    const interaction = userEvent.setup();
    renderApp('/register');
    await screen.findByRole('heading', { name: 'Create an account' });

    await interaction.type(screen.getByLabelText('Email address'), user.email);
    await interaction.type(screen.getByLabelText('Display name'), user.displayName);
    await interaction.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery!');
    await interaction.type(screen.getByLabelText('Confirm password'), 'Different-Password!');
    await interaction.click(screen.getByRole('button', { name: 'Create account' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Passwords do not match');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('aria-describedby', 'registration-error');
  });

  it('logs in, establishes auth context, and opens the intended dashboard', async () => {
    server.use(
      http.post('*/api/auth/login', () => HttpResponse.json({ data: user })),
      http.get('*/api/auth/me', () =>
        HttpResponse.json({ error: { message: 'Authentication is required.' } }, { status: 401 }),
      ),
    );
    const interaction = userEvent.setup();
    renderApp('/organizer/dashboard');
    await screen.findByRole('heading', { name: 'Log in' });
    await interaction.type(screen.getByLabelText('Email address'), user.email);
    await interaction.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery!');
    await interaction.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('heading', { name: 'Organizer dashboard' })).toBeVisible();
    expect(screen.getByText(user.email)).toBeVisible();
  });

  it('uses the same generic message for invalid login credentials', async () => {
    server.use(
      http.post('*/api/auth/login', () =>
        HttpResponse.json({ error: { message: 'Invalid email or password.' } }, { status: 401 }),
      ),
    );
    const interaction = userEvent.setup();
    renderApp('/login');
    await screen.findByRole('heading', { name: 'Log in' });

    await interaction.type(screen.getByLabelText('Email address'), user.email);
    await interaction.type(screen.getByLabelText('Password'), 'Wrong-Password-123!');
    await interaction.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.');
  });

  it('shows server registration conflicts without treating them as success', async () => {
    server.use(
      http.post('*/api/auth/register', () =>
        HttpResponse.json({ error: { message: 'An account already exists.' } }, { status: 409 }),
      ),
    );
    const interaction = userEvent.setup();
    renderApp('/register');
    await screen.findByRole('heading', { name: 'Create an account' });

    await interaction.type(screen.getByLabelText('Email address'), user.email);
    await interaction.type(screen.getByLabelText('Display name'), user.displayName);
    await interaction.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery!');
    await interaction.type(screen.getByLabelText('Confirm password'), 'Correct-Horse-Battery!');
    await interaction.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('An account already exists');
    expect(screen.getByRole('heading', { name: 'Create an account' })).toBeVisible();
  });

  it('logs out successfully and keeps the protected route inaccessible', async () => {
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.json({ data: user })),
      http.post('*/api/auth/logout', () => new HttpResponse(null, { status: 204 })),
    );
    const interaction = userEvent.setup();
    renderApp('/organizer/dashboard');
    await screen.findByRole('heading', { name: 'Organizer dashboard' });
    await interaction.click(screen.getByRole('button', { name: 'Log out' }));

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Organizer dashboard' })).not.toBeInTheDocument();
  });

  it('retains authenticated state and reports a recoverable failed logout', async () => {
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.json({ data: user })),
      http.post('*/api/auth/logout', () => HttpResponse.json({}, { status: 503 })),
    );
    const interaction = userEvent.setup();
    renderApp('/organizer/dashboard');
    await screen.findByRole('heading', { name: 'Organizer dashboard' });
    await interaction.click(screen.getByRole('button', { name: 'Log out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to log out');
    expect(screen.getByRole('heading', { name: 'Organizer dashboard' })).toBeVisible();
  });

  it('does not restore a stale verification response after login and logout', async () => {
    let releaseVerification!: () => void;
    const pendingVerification = new Promise<void>((resolve) => { releaseVerification = resolve; });
    server.use(
      http.get('*/api/auth/me', async () => {
        await pendingVerification;
        return HttpResponse.json({ data: user });
      }),
      http.post('*/api/auth/login', () => HttpResponse.json({ data: user })),
      http.post('*/api/auth/logout', () => new HttpResponse(null, { status: 204 })),
    );
    function AuthActions() {
      const context = useContext(AuthContext);
      if (!context) return null;
      return (
        <>
          <output>{context.state.status}</output>
          <button onClick={() => void context.login(user.email, 'Correct-Horse-Battery!')}>Test login</button>
          <button onClick={() => void context.logout()}>Test logout</button>
        </>
      );
    }

    const interaction = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/events']}>
        <AuthProvider>
          <AuthActions />
        </AuthProvider>
      </MemoryRouter>,
    );
    await interaction.click(screen.getByRole('button', { name: 'Test login' }));
    await interaction.click(screen.getByRole('button', { name: 'Test logout' }));
    expect(await screen.findByText('anonymous')).toBeVisible();
    releaseVerification();

    expect(await screen.findByText('anonymous')).toBeVisible();
  });

  it('does not let an older unauthorized verification overwrite a successful login', async () => {
    let releaseVerification!: () => void;
    const pendingVerification = new Promise<void>((resolve) => { releaseVerification = resolve; });
    server.use(
      http.get('*/api/auth/me', async () => {
        await pendingVerification;
        return HttpResponse.json({}, { status: 401 });
      }),
      http.post('*/api/auth/login', () => HttpResponse.json({ data: user })),
    );
    function AuthActions() {
      const context = useContext(AuthContext);
      if (!context) return null;
      return (
        <>
          <output>{context.state.status}</output>
          <button onClick={() => void context.login(user.email, 'Correct-Horse-Battery!')}>Test login</button>
        </>
      );
    }

    const interaction = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/events']}>
        <AuthProvider>
          <AuthActions />
        </AuthProvider>
      </MemoryRouter>,
    );
    await interaction.click(screen.getByRole('button', { name: 'Test login' }));
    expect(await screen.findByText('authenticated')).toBeVisible();
    releaseVerification();

    expect(await screen.findByText('authenticated')).toBeVisible();
  });
});
