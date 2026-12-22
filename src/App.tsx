import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import './App.css';
import AuthProvider from './auth/AuthProvider';
import useAuth from './auth/useAuth';
import type { EventFormatFilter, EventStatusFilter } from './types/event';
import EventCatalog from './components/EventCatalog';
import EventDetails from './components/EventDetails';
import EventFilter, {
  statusFilterOptions,
  typeFilterOptions,
} from './components/EventFilter';
import EventSummary from './components/EventSummary';
import SearchAndSortControls from './components/SearchAndSortControls';
import { filterEvents, sortEvents } from './domain/eventSelectors';
import useCatalogPreferences from './hooks/useCatalogPreferences';
import useEvents, { getErrorMessage } from './hooks/useEvents';
import LoginForm from './components/LoginForm';
import RegistrationForm from './components/RegistrationForm';
import ProtectedRoute from './components/ProtectedRoute';
import OrganizerDashboard from './pages/OrganizerDashboard';
import CreateEventPage from './pages/CreateEventPage';
import EditEventPage from './pages/EditEventPage';
import SupportReference from './components/SupportReference';
import { ApiError } from './api/apiClient';
import ParticipantRegistrations from './pages/ParticipantRegistrations';
import OrganizerCheckInPage from './pages/OrganizerCheckInPage';

function getReturnFocusEventId(state: unknown): number | null {
  if (
    typeof state !== 'object' ||
    state === null ||
    !('focusEventId' in state)
  ) {
    return null;
  }
  const { focusEventId } = state;
  return typeof focusEventId === 'number' && Number.isSafeInteger(focusEventId)
    ? focusEventId
    : null;
}

function CatalogPage() {
  const request = useEvents();
  const location = useLocation();
  const {
    catalogPreferences,
    updateCatalogPreference: updatePreference,
  } = useCatalogPreferences();
  const [statusFilter, setStatusFilter] = useState<EventStatusFilter>('all');
  const [locationFilter, setLocationFilter] = useState('all');
  const returnFocusEventId = getReturnFocusEventId(location.state);

  useEffect(() => {
    if (request.status !== 'success' || returnFocusEventId === null) {
      return;
    }

    const returnLink = document.getElementById(
      `event-details-link-${returnFocusEventId}`,
    );
    (returnLink ?? document.querySelector<HTMLElement>('.app-content h1'))?.focus();
  }, [request.status, returnFocusEventId]);

  if (request.status === 'loading') {
    return (
      <>
        <h1 tabIndex={-1}>Community Events</h1>
        <section className="request-state" aria-busy="true">
          <p role="status">Loading upcoming events...</p>
        </section>
      </>
    );
  }

  if (request.status === 'error') {
    return (
      <>
        <h1 tabIndex={-1}>Unable to Load Events</h1>
        <section className="request-state" role="alert" aria-atomic="true">
          <p>{getErrorMessage(request.error.kind)}</p>
          <SupportReference requestId={request.error.requestId} />
          <button type="button" onClick={request.refresh}>
            Retry loading events
          </button>
        </section>
      </>
    );
  }

  const { events, refreshStatus, refreshError } = request;
  const locations = [...new Set(events.map((event) => `${event.city}, ${event.state}`))]
    .sort((a, b) => a.localeCompare(b));
  const visibleEvents = sortEvents(
    filterEvents(events, {
      status: statusFilter,
      type: catalogPreferences.selectedFormat,
      search: catalogPreferences.searchQuery,
      location: locationFilter,
    }),
    catalogPreferences.sortOption,
  );

  return (
    <>
      <h1 tabIndex={-1}>Community Events</h1>
      <section id="dashboard">
        <h2>Event Dashboard</h2>
        <EventSummary events={visibleEvents} />
      </section>

      <section id="events">
        <div className="event-toolbar">
          <div className="event-filters">
            <SearchAndSortControls
              value={catalogPreferences.searchQuery}
              onSearchChange={(nextSearch) =>
                updatePreference('searchQuery', nextSearch)
              }
              sortBy={catalogPreferences.sortOption}
              onSortChange={(nextSort) =>
                updatePreference('sortOption', nextSort)
              }
              density={catalogPreferences.resultsDensity}
              onDensityChange={(nextDensity) =>
                updatePreference('resultsDensity', nextDensity)
              }
            />
            <EventFilter
              id="status-filter"
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={statusFilterOptions}
            />
            <EventFilter
              id="type-filter"
              label="Format"
              value={catalogPreferences.selectedFormat}
              onChange={(nextFormat: EventFormatFilter) =>
                updatePreference('selectedFormat', nextFormat)
              }
              options={typeFilterOptions}
            />
            <div className="event-filter">
              <label htmlFor="location-filter">Location</label>
              <select
                id="location-filter"
                value={locationFilter}
                onChange={(event) => setLocationFilter(event.currentTarget.value)}
              >
                <option value="all">All Locations</option>
                {locations.map((location) => (
                  <option key={location} value={location}>
                    {location}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button type="button" onClick={request.refresh}>
            Refresh events
          </button>
        </div>

        {refreshStatus === 'refreshing' && (
          <p role="status" aria-atomic="true">Refreshing events...</p>
        )}
        {refreshStatus === 'error' && refreshError && (
          <div role="alert" className="request-state">
            <p>{getErrorMessage(refreshError.kind)}</p>
            <SupportReference requestId={refreshError.requestId} />
            <button type="button" onClick={request.refresh}>
              Retry refresh
            </button>
          </div>
        )}

        <EventCatalog
          events={visibleEvents}
          totalCount={events.length}
          density={catalogPreferences.resultsDensity}
        />
      </section>
    </>
  );
}

function AppRoutes() {
  const location = useLocation();
  const { state, logout } = useAuth();
  const [logoutError, setLogoutError] = useState('');
  const [logoutRequestId, setLogoutRequestId] = useState<string | undefined>();
  const previousPathnameRef = useRef(location.pathname);
  const returnFocusEventId = getReturnFocusEventId(location.state);

  useEffect(() => {
    document.title = location.pathname.startsWith('/events/')
      ? 'Event Details | Trainer Events'
      : location.pathname === '/dashboard/registrations'
        ? 'My Registrations | Trainer Events'
        : 'Community Events | Trainer Events';

    if (previousPathnameRef.current !== location.pathname) {
      previousPathnameRef.current = location.pathname;
      if (location.pathname !== '/events' || returnFocusEventId === null) {
        document.querySelector<HTMLElement>('.app-content h1')?.focus();
      }
    }
  }, [location.pathname, returnFocusEventId]);

  return (
    <>
      <header className="app-header">
        <nav aria-label="Primary navigation">
          <Link to="/events">Event Catalog</Link>
          {state.status === 'authenticated' ? (
            <div className="authenticated-navigation">
              <span>{state.user.displayName}</span>
              <Link to="/organizer/dashboard">Organizer dashboard</Link>
              <Link to="/dashboard/registrations">My registrations</Link>
              <button
                type="button"
                onClick={() => {
                  setLogoutError('');
                  setLogoutRequestId(undefined);
                  void logout().catch((error: unknown) => {
                    setLogoutError('Unable to log out. Please try again.');
                    setLogoutRequestId(
                      error instanceof ApiError ? error.requestId : undefined,
                    );
                  });
                }}
              >
                Log out
              </button>
            </div>
          ) : state.status === 'anonymous' ? (
            <div className="public-auth-navigation">
              <Link to="/login">Log in</Link>
              <Link to="/register">Register</Link>
            </div>
          ) : null}
        </nav>
        {logoutError && (
          <div className="auth-error" role="alert">
            <p>{logoutError}</p>
            <SupportReference requestId={logoutRequestId} />
          </div>
        )}
      </header>

      <main className="app-content">
        <Routes>
          <Route path="/" element={<Navigate to="/events" replace />} />
          <Route path="/events" element={<CatalogPage />} />
          <Route path="/events/:eventId" element={<EventDetails />} />
          <Route
            path="/login"
            element={
              state.status === 'authenticated'
                ? <Navigate to="/organizer/dashboard" replace />
                : state.status === 'initializing'
                  ? <p role="status">Verifying your session...</p>
                  : <LoginForm />
            }
          />
          <Route
            path="/register"
            element={
              state.status === 'authenticated'
                ? <Navigate to="/organizer/dashboard" replace />
                : state.status === 'initializing'
                  ? <p role="status">Verifying your session...</p>
                  : <RegistrationForm />
            }
          />
          <Route
            path="/organizer/dashboard"
            element={
              <ProtectedRoute>
                <OrganizerDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/registrations"
            element={
              <ProtectedRoute>
                <ParticipantRegistrations />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/events/new"
            element={
              <ProtectedRoute>
                <CreateEventPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/events/:eventId/edit"
            element={
              <ProtectedRoute>
                <EditEventPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/events/:eventId/check-in"
            element={
              <ProtectedRoute>
                <OrganizerCheckInPage />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to="/events" replace />} />
        </Routes>
      </main>
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}

export default App;
