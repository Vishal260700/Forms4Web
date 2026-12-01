import { Mail } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductEmpty, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { useToast } from './Toast';
import { closeWorkspaceUserJot } from './WorkspaceUserJot';
import './workspace-team.css';

export function WorkspaceInvitations({ session }) {
  const invitations = useProductResource('/me/workspace-invitations', session.user.id, 10_000);
  const formatDate = useProductDate();

  return <>
    <ProductSectionHeader title="Workspace invitations">
      Invitations sent to {session.user.email}.
    </ProductSectionHeader>
    {invitations.loading && <ProductLoading label="Checking invitations…" />}
    <ProductNotice error={invitations.error} />
    {invitations.error && <ProductButton styleType="secondary" onClick={invitations.reload}>Try again</ProductButton>}
    {invitations.data && (invitations.data.invitations.length ? (
      <ul className="workspace-invitations-list" aria-label="Pending workspace invitations">
        {invitations.data.invitations.map(({ id, name, access, expiresAt }) => (
          <li className="product-panel workspace-invitation-card" key={id}>
            <div>
              <h2>{name}</h2>
              <p>{access === 'edit' ? 'Form editor' : 'View only'} · Expires <time dateTime={expiresAt}>{formatDate(expiresAt)}</time></p>
            </div>
            <ProductLink to={`/app/invite/${encodeURIComponent(id)}`} aria-label={`Review invitation to ${name}`}>Review invitation</ProductLink>
          </li>
        ))}
      </ul>
    ) : <ProductEmpty icon={Mail} heading="No pending invitations">
      New invitations to this email will appear here.
    </ProductEmpty>)}
    {session.onboarding && <div className="product-actions"><ProductLink styleType="secondary" to="/app">Back to workspace setup</ProductLink></div>}
  </>;
}

export default function WorkspaceInvitation({ session, onSession }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);
  const workspace = session.workspaces.find(item => item.id === id);
  const invitation = useProductResource(workspace ? null : `/workspace/invitations/${encodeURIComponent(id)}`);
  const canOpen = workspace || invitation.data?.accepted;
  const expiresAt = invitation.data?.expiresAt;
  const formatDate = useProductDate();

  function openWorkspace() {
    void run(async () => {
      const next = await productApi('/workspace/join', { method: 'POST', body: { id } });
      onSession(next);
      navigate('/app', { replace: true });
      toast.success(canOpen ? 'Workspace opened.' : 'Invitation accepted.');
    });
  }

  function changeAccount() {
    void run(async () => {
      await productApi('/auth/logout', { method: 'POST' });
      closeWorkspaceUserJot(true);
      navigate(`/app/invite/${encodeURIComponent(id)}`, { replace: true });
      onSession(null);
      toast.success('Signed out.');
    });
  }

  return <>
    <ProductSectionHeader title="Workspace invitation">
      {canOpen ? `Open ${(workspace ?? invitation.data).name} in Forms4Web.` : invitation.data
        ? `Join ${invitation.data.name} with ${invitation.data.access === 'edit' ? 'form editing' : 'view-only'} access.`
        : 'Use the email address that received the invitation.'}
    </ProductSectionHeader>
    <section className="product-panel">
      <p>Signed in as <strong>{session.user.email}</strong>.</p>
      {expiresAt && !canOpen && <p className="product-field-hint">Invitation expires <time dateTime={expiresAt}>{formatDate(expiresAt)}</time>.</p>}
      {invitation.loading && <ProductLoading label="Checking invitation…" />}
      <ProductNotice error={invitation.error} />
      <div className="product-actions">
        {(canOpen || invitation.data) && <ProductButton disabled={busy} onClick={openWorkspace}>{canOpen ? 'Open workspace' : 'Accept invitation'}</ProductButton>}
        <ProductButton disabled={busy} styleType="secondary" onClick={changeAccount}>Sign in with another email</ProductButton>
        {invitation.error && <ProductLink styleType="secondary" to="/app/invitations">View invitations</ProductLink>}
      </div>
    </section>
  </>;
}
