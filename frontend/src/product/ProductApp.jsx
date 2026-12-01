import { Activity, Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductBrand, ProductButton, ProductDateProvider, ProductLoading, ProductNotice } from './components';
import FormWorkspace from './FormWorkspace';
import FormsLibrary, { LegacyCreateForm } from './FormsLibrary';
import WorkspaceApiKeys from './WorkspaceApiKeys';
import { ProfilePage } from './WorkspaceAccount';
import { LinkedEmailsPage } from './WorkspaceLinkedEmails';
import WorkspaceDashboard from './WorkspaceDashboard';
import WorkspaceFiles, { WorkspaceFileLink } from './WorkspaceFiles';
import WorkspaceInvitation, { WorkspaceInvitations } from './WorkspaceInvitation';
import WorkspaceOnboarding from './WorkspaceOnboarding';
import { useToast } from './Toast';
import WorkspaceShell from './WorkspaceShell';
import BillingPage from './WorkspaceBilling';
import TeamPage from './WorkspaceTeam';
import './product.css';

const googleSignInMessages = new Map([
  ['cancelled', new Error('Google sign-in was cancelled.')],
  ['retry', new Error('Google sign-in could not complete. Try again.')],
  ['email-code', new Error('Sign in with an email code to confirm access to this address.')],
  ['google-account', new Error('Use a verified Gmail or Google Workspace account. For an existing workspace, use your Forms4Web account address.')],
]);
const workspaceTitles = new Map([
  ['/app', 'Dashboard'],
  ['/app/forms', 'Forms'],
  ['/app/files', 'File manager'],
  ['/app/billing', 'Billing & usage'],
  ['/app/account/team', 'Team management'],
  ['/app/invitations', 'Workspace invitations'],
  ['/app/account/emails', 'Linked emails'],
  ['/app/account/profile', 'My account'],
  ['/app/api-keys', 'API keys'],
]);
const formTabTitles = { setup: 'Form setup', settings: 'Form settings', submissions: 'Submissions', integrations: 'Integrations' };
const invitationPath = /^\/app\/invite\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i;

function workspaceTitle(pathname, forms) {
  const route = pathname.replace(/\/+$/, '');
  if (invitationPath.test(route)) return 'Workspace invitation';
  if (route.startsWith('/app/files/')) return 'Attachment';
  if (!route.startsWith('/app/forms/')) return workspaceTitles.get(route) ?? 'Workspace';
  const [, , , id, tab = 'setup'] = route.split('/');
  const name = forms?.find(form => form.id === id)?.name;
  const section = Object.hasOwn(formTabTitles, tab) ? formTabTitles[tab] : formTabTitles.setup;
  return name ? `${section} · ${name}` : section;
}

function AuthIllustration() {
  return (
    <div className="product-auth-art" aria-hidden="true">
      <div className="product-auth-dots" />
      <div className="product-auth-code">
        <div><span /><span /><span /></div>
        <pre><code><span>&lt;form</span> method=<em>"POST"</em><span>&gt;</span>{'\n'}  &lt;input name=<em>"email"</em> /&gt;{'\n'}  &lt;textarea name=<em>"message"</em>&gt;{'\n'}  &lt;/textarea&gt;{'\n'}<span>&lt;/form&gt;</span></code></pre>
      </div>
      <div className="product-auth-mail"><Mail size={42} strokeWidth={1.8} /></div>
      <div className="product-auth-ping"><Activity size={27} strokeWidth={2} /></div>
    </div>
  );
}

function AuthPage({ onAuth }) {
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [usingPassword, setUsingPassword] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const { busy, error, run, clearError } = useProductAction(failure => {
    if (![400, 401].includes(failure.status)) toast.error(failure);
  });
  const { pathname, search } = useLocation();
  const [params] = useSearchParams();
  const { data: authOptions, loading: loadingOptions, error: optionsError, reload: reloadOptions } = useProductResource('/auth/options');
  const creating = pathname === '/app/new' || (pathname === '/app/forms' && params.get('new') === 'true');
  const invited = invitationPath.test(pathname);
  const localSignIn = authOptions && authOptions.email !== false;
  const googleOnly = authOptions?.google && !localSignIn;

  function requestCode() {
    return run(async () => {
      const result = await productApi('/auth/request', { method: 'POST', body: { email } });
      setChallenge(result);
      if (challenge) toast.success('A new sign-in code is ready.');
    });
  }

  function verifyCode() {
    return run(async () => {
      const result = await productApi('/auth/verify', { method: 'POST', body: { email, code } });
      onAuth(result);
      toast.success('Signed in.');
    });
  }

  function signInWithPassword() {
    return run(async () => {
      const result = await productApi('/auth/password', { method: 'POST', body: { email, password } });
      setPassword('');
      onAuth(result);
      toast.success('Signed in.');
    });
  }

  function signInWithGoogle() {
    void run(async () => {
      const { url } = await productApi('/auth/google/start', { method: 'POST', body: { returnTo: pathname + search } });
      window.location.assign(url);
    });
  }

  function submit(event) {
    event.preventDefault();
    if (challenge) void verifyCode();
    else if (usingPassword) void signInWithPassword();
    else void requestCode();
  }

  function togglePassword() {
    setUsingPassword(value => !value);
    setPassword('');
    clearError();
  }

  return (
    <div className="product-auth">
      <header className="product-auth-header"><ProductBrand /><ProviderLink to="/docs">Documentation</ProviderLink></header>
      <main className="product-auth-body">
        <div className="product-auth-card">
          <span className="product-icon-tile" data-color="lavender"><Mail size={24} aria-hidden="true" /></span>
          <h1>{challenge ? 'Check your email' : invited ? 'Join a workspace' : creating ? 'Create your first form' : 'Sign in to Forms4Web'}</h1>
          {authOptions && <p>{challenge ? <>Enter the six-digit code for <strong>{email}</strong>.</> : invited ? 'Sign in with the account that received the invitation.' : googleOnly ? 'Sign in with your Google account to open your workspace.' : usingPassword ? 'Use the password set in My account.' : creating ? 'Verify your email to create a form and get your access key.' : 'Use a one-time email code to open your workspace.'}</p>}
          {params.get('account') === 'deletion-scheduled' && <ProductNotice>Account deletion has been scheduled for 30 days from now.</ProductNotice>}
          {pathname === '/app/forms' && params.get('google-sheets') === 'restart' && <p className="product-inline-note">Sign in to return to your forms and restart Google Sheets setup.</p>}
          <ProductNotice error={optionsError || ([400, 401].includes(error?.status) && error) || (!challenge && googleSignInMessages.get(params.get('google')))} />
          {loadingOptions && <ProductLoading label="Loading sign-in options…" />}
          {optionsError && <ProductButton styleType="secondary" onClick={reloadOptions}>Try again</ProductButton>}
          {authOptions?.google && !challenge && <ProductButton className="product-auth-google" disabled={busy} onClick={signInWithGoogle}>{busy ? 'Connecting…' : 'Sign in with Google'}</ProductButton>}
          {localSignIn && <form className="product-fields" onSubmit={submit}>
            {challenge ? (
              <label key="code">
                Verification code
                <input required autoFocus name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} />
              </label>
            ) : (
              <label key="email">
                Email address
                <input autoComplete="email" name="email" type="email" placeholder="you@example.com" maxLength={254} required value={email} onChange={(event) => setEmail(event.target.value.trim())} />
              </label>
            )}
            {usingPassword && <label>Password<input required name="password" type="password" autoComplete="current-password" maxLength={128} value={password} onChange={event => setPassword(event.target.value)} /></label>}
            <ProductButton type="submit" disabled={busy}>{busy ? 'Working…' : challenge ? 'Verify and continue' : usingPassword ? 'Sign in' : 'Email me a code'}</ProductButton>
          </form>}
          {challenge?.devCode && <p className="product-dev-code">Local development code <strong>{challenge.devCode}</strong></p>}
          {localSignIn && (challenge ? (
            <div className="product-auth-actions">
              <ProductButton styleType="text" disabled={busy} onClick={() => { setChallenge(null); setCode(''); clearError(); }}>Change email</ProductButton>
              <ProductButton styleType="text" disabled={busy} onClick={() => { setCode(''); void requestCode(); }}>Send a new code</ProductButton>
            </div>
          ) : (
            <ProductButton styleType="text" className="product-auth-mode" disabled={busy} onClick={togglePassword}>{usingPassword ? 'Use a one-time email code' : 'Sign in with a password'}</ProductButton>
          ))}
          {authOptions && !challenge && <p className="product-auth-legal">Read our <ProviderLink to="/terms">Terms of Service</ProviderLink> and <ProviderLink to="/privacy">Privacy Policy</ProviderLink>.</p>}
        </div>
        <AuthIllustration />
      </main>
    </div>
  );
}

export default function ProductApp() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const [sessionOverride, setSessionOverride] = useState(undefined);
  const sessionVersion = useRef(0);
  const { data, loading, error, reload } = useProductResource('/me');
  const session = sessionOverride === undefined ? data : sessionOverride;
  const reviewingInvitation = invitationPath.test(pathname) || pathname.replace(/\/+$/, '') === '/app/invitations';
  const onboarding = session?.onboarding && !reviewingInvitation;
  const forms = useProductResource(session && !onboarding ? `/forms?${new URLSearchParams({ workspace: session.workspace.id })}` : null, session?.workspace.id);
  const title = onboarding ? 'Workspace setup' : session ? workspaceTitle(pathname, forms.data?.forms) : loading ? 'Workspace' : 'Sign in';
  useEffect(() => {
    document.title = `${title} · Forms4Web`;
  }, [title]);

  function updateSession(next) {
    sessionVersion.current += 1;
    setSessionOverride(next);
  }

  function refreshSession() {
    forms.reload();
    const version = ++sessionVersion.current;
    void productApi('/me').then(
      (next) => { if (version === sessionVersion.current) setSessionOverride(next); },
      (failure) => { if (version === sessionVersion.current && failure.status === 401) setSessionOverride(null); },
    );
  }

  if (!session && sessionOverride === undefined && loading) return <div className="product-loading-page"><ProductBrand /><ProductLoading label="Opening your workspace…" /></div>;
  if (!session && sessionOverride === undefined && error?.status !== 401) {
    return <div className="product-loading-page"><ProductBrand /><ProductNotice error={error} /><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></div>;
  }
  if (!session) return <AuthPage onAuth={updateSession} />;
  if (onboarding) return <WorkspaceOnboarding key={session.user.id} session={session} onSession={updateSession} />;
  if (pathname === '/app/login' || pathname === '/app/login/') {
    return <Navigate to={params.get('next') === 'feedback-board' ? '/feedback/board' : '/app'} replace />;
  }

  return (
    <ProductDateProvider timezone={session.user.timezone}>
      <WorkspaceShell session={session} forms={forms.data?.forms || []} onSession={updateSession}>
        <Routes key={session.workspace.id}>
          <Route index element={<WorkspaceDashboard workspace={session.workspace} formsResource={forms} onSession={updateSession} onRefresh={refreshSession} />} />
          <Route path="dashboard" element={<Navigate to="/app" replace />} />
          <Route path="new" element={<LegacyCreateForm canManage={session.workspace.canManageForms} />} />
          <Route path="invite/:id" element={<WorkspaceInvitation session={session} onSession={updateSession} />} />
          <Route path="invitations" element={<WorkspaceInvitations session={session} />} />
          <Route path="forms" element={<FormsLibrary session={session} formsResource={forms} onSession={updateSession} onChanged={refreshSession} />} />
          <Route path="forms/:id/:tab?" element={<FormWorkspace session={session} onChanged={refreshSession} onSession={updateSession} />} />
          <Route path="files" element={<WorkspaceFiles session={session} onChanged={refreshSession} />} />
          <Route path="files/:fileId" element={<WorkspaceFileLink session={session} onSession={updateSession} />} />
          <Route path="team" element={<Navigate to="/app/account/team" replace />} />
          <Route path="account/team" element={<TeamPage session={session} />} />
          <Route path="billing" element={<BillingPage session={session} onSession={updateSession} onRefresh={refreshSession} />} />
          <Route path="account" element={<Navigate to="/app/account/profile" replace />} />
          <Route path="account/api-keys" element={<Navigate to="/app/api-keys" replace />} />
          <Route path="account/security" element={<Navigate to="/app/account/profile" replace />} />
          <Route path="account/preferences" element={<Navigate to="/app/account/profile#notifications" replace />} />
          <Route path="account/emails" element={<LinkedEmailsPage session={session} />} />
          <Route path="account/profile" element={<ProfilePage session={session} onSession={updateSession} />} />
          <Route path="api-keys" element={session.workspace.role === 'owner' ? <WorkspaceApiKeys session={session} /> : <Navigate to="/app" replace />} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Routes>
      </WorkspaceShell>
    </ProductDateProvider>
  );
}
