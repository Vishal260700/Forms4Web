import { useNavigate, useParams } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { closeWorkspaceUserJot } from './WorkspaceUserJot';

export default function WorkspaceInvitation({ session, onSession }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { busy, error, run } = useProductAction();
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
    });
  }

  function changeAccount() {
    void run(async () => {
      await productApi('/auth/logout', { method: 'POST' });
      closeWorkspaceUserJot(true);
      navigate(`/app/invite/${encodeURIComponent(id)}`, { replace: true });
      onSession(null);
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
      <ProductNotice error={error ?? invitation.error} />
      <div className="product-actions">
        {(canOpen || invitation.data) && <ProductButton disabled={busy} onClick={openWorkspace}>{canOpen ? 'Open workspace' : 'Accept invitation'}</ProductButton>}
        <ProductButton disabled={busy} styleType="secondary" onClick={changeAccount}>Sign in with another email</ProductButton>
        {invitation.error && <ProductLink styleType="secondary" to="/app">Go to dashboard</ProductLink>}
      </div>
    </section>
  </>;
}
