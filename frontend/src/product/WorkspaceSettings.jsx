import { Plus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductConfirm, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';

function accessLabel(access) {
  return access === 'edit' ? 'Form editor' : 'View only';
}

function TeamAccessField({ defaultValue = 'view', editorAvailable = true }) {
  return <label>Workspace access
    <select name="access" defaultValue={defaultValue} required>
      <option value="view">View only</option>
      <option value="edit" disabled={!editorAvailable}>Form editor</option>
    </select>
    <span className="product-field-hint">Form editors can create and organize forms, configure delivery, and moderate submissions. Owners manage team access and billing, replace form keys, and delete forms.</span>
  </label>;
}

function WorkspaceGeneral({ workspace, onSession }) {
  const [notice, setNotice] = useState('');
  const edit = useProductAction();
  const create = useProductAction();
  const navigate = useNavigate();

  function save(event) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    setNotice('');
    void edit.run(async () => {
      const session = await productApi('/workspace', { method: 'PATCH', body: { name } });
      onSession(session);
      setNotice('Workspace name saved.');
    });
  }

  function add(event) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    void create.run(async () => {
      const session = await productApi('/workspace', { method: 'POST', body: { name } });
      onSession(session);
      navigate('/app');
    });
  }

  return (
    <div className="product-compose-grid product-workspace-grid">
      <section className="product-panel">
        <h2>Workspace details</h2>
        <p>Your workspace keeps forms, team members, and billing together.</p>
        {workspace.role === 'owner' ? (
          <form className="product-fields" onSubmit={save}>
            <label>Workspace name<input name="name" required defaultValue={workspace.name} maxLength={100} /></label>
            <ProductNotice error={edit.error}>{notice}</ProductNotice>
            <div className="product-actions"><ProductButton type="submit" disabled={edit.busy}>{edit.busy ? 'Saving…' : 'Save workspace'}</ProductButton></div>
          </form>
        ) : <p className="product-inline-note">You are a member of {workspace.name}.</p>}
      </section>
      <section className="product-panel">
        <h2>Create a workspace</h2>
        <p>Use a separate workspace for another team or project.</p>
        <form className="product-fields" onSubmit={add}>
          <label>New workspace name<input name="name" required placeholder="Studio projects" maxLength={100} /></label>
          <ProductNotice error={create.error} />
          <div className="product-actions"><ProductButton styleType="secondary" type="submit" disabled={create.busy}><Plus size={17} aria-hidden="true" /> {create.busy ? 'Creating…' : 'Create workspace'}</ProductButton></div>
        </form>
      </section>
    </div>
  );
}

function MemberAction({ member, onChanged }) {
  const action = useProductAction();
  function remove() {
    return action.run(async () => {
      await productApi(`/workspace/members/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
      onChanged();
    });
  }

  return <ProductConfirm title="Remove this member?" description={`${member.email} will lose access to this workspace.`} confirmText="Remove member" onConfirm={remove} error={action.error} busy={action.busy} />;
}

function ChangeMemberAccess({ member, editorAvailable, onChanged, onClose }) {
  const action = useProductAction();

  function save(event) {
    event.preventDefault();
    const access = new FormData(event.currentTarget).get('access');
    if (access === member.access) return onClose();
    void action.run(async () => {
      const { member: updated } = await productApi(`/workspace/members/${encodeURIComponent(member.id)}`, { method: 'PATCH', body: { access } });
      onChanged(updated);
    });
  }

  return <WorkspaceDialog title="Change team access" description={member.email} busy={action.busy} onClose={onClose}>
    {close => <form className="product-fields" onSubmit={save}>
      <TeamAccessField defaultValue={editorAvailable ? member.access : 'view'} editorAvailable={editorAvailable} />
      <ProductNotice error={action.error} />
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={action.busy} onClick={close}>Cancel</ProductButton>
        <ProductButton type="submit" disabled={action.busy}>{action.busy ? 'Saving…' : 'Save access'}</ProductButton>
      </div>
    </form>}
  </WorkspaceDialog>;
}

function InvitationAction({ invitation, onChanged }) {
  const action = useProductAction();
  function cancel() {
    return action.run(async () => {
      await productApi(`/workspace/invitations/${encodeURIComponent(invitation.id)}`, { method: 'DELETE' });
      onChanged();
    });
  }

  return <ProductConfirm title="Cancel this invitation?" description={`${invitation.email} will need a new invitation to join.`} confirmText="Cancel invite" onConfirm={cancel} error={action.error} busy={action.busy} />;
}

const inviteDelivery = {
  queued: 'Email queued',
  delivered: 'Accepted by email provider',
  failed: 'Email could not be sent',
  captured: 'Link ready',
};

function InvitationDelivery({ invitation, onChanged }) {
  const action = useProductAction();
  const [copied, setCopied] = useState(false);

  function copy() {
    void action.run(async () => {
      await navigator.clipboard.writeText(invitation.url);
      setCopied(true);
    });
  }

  function resend() {
    void action.run(async () => {
      await productApi('/workspace/invitations', { method: 'POST', body: { email: invitation.email, access: invitation.access } });
      setCopied(false);
      onChanged();
    });
  }

  return <div className="product-team-actions">
    <ProductButton styleType="secondary" disabled={action.busy} onClick={copy} aria-label={`Copy invitation link for ${invitation.email}`}>{copied ? 'Copied' : 'Copy link'}</ProductButton>
    <ProductButton styleType="secondary" disabled={action.busy || invitation.delivery === 'queued'} onClick={resend} aria-label={`Resend invitation to ${invitation.email}`}>Resend</ProductButton>
    <InvitationAction invitation={invitation} onChanged={onChanged} />
    <ProductNotice error={action.error} />
  </div>;
}

function InviteMember({ onInvited, onClose }) {
  const invite = useProductAction();

  function send(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get('email')).trim();
    void invite.run(async () => {
      const { invitation } = await productApi('/workspace/invitations', { method: 'POST', body: { email, access: fields.get('access') } });
      onInvited(invitation.email);
      onClose();
    });
  }

  return (
    <WorkspaceDialog title="Invite a team member" description="Choose what this teammate can do in your workspace." busy={invite.busy} onClose={onClose}>
      {close => (
        <form className="product-fields" onSubmit={send}>
          <label>Email address<input required autoComplete="off" type="email" name="email" placeholder="teammate@example.com" maxLength={254} data-initial-focus /></label>
          <TeamAccessField />
          <ProductNotice error={invite.error} />
          <div className="product-actions">
            <ProductButton styleType="secondary" onClick={close} disabled={invite.busy}>Cancel</ProductButton>
            <ProductButton type="submit" disabled={invite.busy}>{invite.busy ? 'Inviting…' : 'Send invitation'}</ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}

function WorkspaceMembers({ session }) {
  const [notice, setNotice] = useState('');
  const [inviting, setInviting] = useState(false);
  const [changingAccess, setChangingAccess] = useState(null);
  const { data, loading, error, reload } = useProductResource('/workspace/members', session.workspace.id, 10_000);
  const productDate = useProductDate();
  const canManage = session.workspace.role === 'owner';
  const canInvite = canManage && session.capabilities?.team !== false;
  const members = data?.members || [];
  const invitations = data?.invitations || [];
  const seatLimit = session.workspace.memberLimit - 1;
  const usedSeats = members.filter(member => member.role !== 'owner').length + invitations.length;
  const hasOpenSeat = usedSeats < seatLimit;
  const editorAvailable = canInvite && members.length <= session.workspace.memberLimit;

  function invited(email) {
    setNotice(`Invitation created for ${email}.`);
    reload();
  }

  function accessChanged(member) {
    setChangingAccess(null);
    setNotice(`Updated access for ${member.email} to ${accessLabel(member.access).toLowerCase()}.`);
    reload();
  }

  return (
    <section className="product-panel">
      <div className="product-panel-heading">
        <div><h2>Members</h2><p>{canManage ? 'Manage access to forms and submissions.' : 'People with access to this workspace.'}</p></div>
        {data && canInvite && hasOpenSeat
          ? <ProductButton aria-haspopup="dialog" onClick={() => { setNotice(''); setInviting(true); }}><Plus size={17} aria-hidden="true" /> Invite member</ProductButton>
          : <span className="product-icon-tile" data-color="mint"><UsersRound size={21} aria-hidden="true" /></span>}
      </div>
      {loading && <ProductLoading label="Loading members…" />}
      <ProductNotice error={error}>{notice}</ProductNotice>
      {data && (seatLimit > 0 || usedSeats > 0) && <p className="product-field-hint">{usedSeats} of {seatLimit.toLocaleString()} teammate seats in use{invitations.length > 0 ? ', including pending invitations' : ''}.</p>}
      {members.length > 0 && (
        <ul className="product-team-list">
          {members.map((member) => (
            <li key={member.id}>
              <span className="product-icon-tile" data-color="lavender" aria-hidden="true">{member.email[0]?.toUpperCase()}</span>
              <div className="product-row-grow"><strong>{member.email}</strong><small>{member.role === 'owner' ? 'Owner' : accessLabel(member.access)}{member.access === 'edit' && member.role !== 'owner' && !session.capabilities?.team ? ' · Editing paused on this plan' : ''}{member.id === session.user.id ? ' · You' : ''}</small></div>
              {canManage && member.role !== 'owner' && <div className="product-team-actions">
                {(editorAvailable || member.access === 'edit') && <ProductButton styleType="secondary" aria-label={`Change access for ${member.email}`} onClick={() => setChangingAccess(member)}>Change access</ProductButton>}
                <MemberAction member={member} onChanged={reload} />
              </div>}
            </li>
          ))}
        </ul>
      )}
      {canManage && !canInvite && <div className="product-workspace-callout"><p>Invite colleagues with a plan that includes team seats.</p><UpgradeFeatureButton feature="team">Invite a teammate</UpgradeFeatureButton></div>}
      {data && canInvite && !hasOpenSeat && <div className="product-workspace-callout"><p>All teammate seats are in use or reserved by invitations.</p><ProductLink styleType="secondary" to="/app/billing">Manage team capacity</ProductLink></div>}
      {canManage && invitations.length > 0 && (
        <div className="product-pending-invites">
          <h3>Pending invitations</h3>
          <p>Invitees sign in with the invited address and accept the invitation.</p>
          <ul className="product-team-list">
            {invitations.map((invitation) => (
              <li key={invitation.id}>
                <div className="product-row-grow"><strong>{invitation.email}</strong><small>{accessLabel(invitation.access)} · Expires {productDate(invitation.expiresAt)}{inviteDelivery[invitation.delivery] && ` · ${inviteDelivery[invitation.delivery]}`}</small></div>
                <InvitationDelivery invitation={invitation} onChanged={reload} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {inviting && <InviteMember onInvited={invited} onClose={() => setInviting(false)} />}
      {changingAccess && <ChangeMemberAccess member={changingAccess} editorAvailable={editorAvailable} onChanged={accessChanged} onClose={() => setChangingAccess(null)} />}
    </section>
  );
}

export function TeamPage({ session, onSession }) {
  return (
    <>
      <ProductSectionHeader title="Team">People and workspace settings for {session.workspace.name}.</ProductSectionHeader>
      <WorkspaceMembers session={session} />
      <WorkspaceGeneral workspace={session.workspace} onSession={onSession} />
    </>
  );
}

export { default as BillingPage } from './WorkspaceBilling';
