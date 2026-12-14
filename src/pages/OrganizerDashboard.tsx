import useAuth from '../auth/useAuth';

export default function OrganizerDashboard() {
  const { state } = useAuth();
  if (state.status !== 'authenticated') return null;

  return (
    <>
      <h1>Organizer dashboard</h1>
      <section aria-labelledby="account-heading">
        <h2 id="account-heading">Account information</h2>
        <dl>
          <dt>Name</dt>
          <dd>{state.user.displayName}</dd>
          <dt>Email</dt>
          <dd>{state.user.email}</dd>
          <dt>Account created</dt>
          <dd>{new Date(state.user.createdAt).toLocaleString()}</dd>
        </dl>
      </section>
    </>
  );
}
