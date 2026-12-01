import { ChevronLeft, ChevronRight, Copy, Pencil, Plus, RefreshCw, Search, Trash2, UserCheck, UserMinus } from 'lucide-react';
import { useState } from 'react';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductIconButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import { workspaceBillingPath } from './billing-workspace';
import './workspace-team.css';

const pageSize = 10;
const deliveryLabels = {
  queued: 'Email queued',
  delivered: 'Accepted by email provider',
  failed: 'Email could not be sent',
  captured: 'Link ready',
};
const statusLabels = { active: 'Active', inactive: 'Inactive', pending: 'Pending invite', expired: 'Expired invite' };

function accessLabel(access) {
  return access === 'edit' ? 'Form editor' : 'View only';
}

function TeamAccessField({ defaultValue = 'view', editorAvailable = true }) {
  return <label>Workspace access
    <SelectField name="access" defaultValue={defaultValue} required options={[
      { value: 'view', label: 'View only' }, { value: 'edit', label: 'Form editor', disabled: !editorAvailable },
    ]} />
    <span className="product-field-hint">Form editors can create and organize forms, configure delivery, and moderate submissions. Owners manage team access and billing.</span>
  </label>;
}

function TeamEditor({ member, editorAvailable, onChanged, onClose }) {
  const toast = useToast();
  const { busy, error, run } = useProductAction(failure => {
    if (![400, 409, 422].includes(failure.status)) toast.error(failure);
  });

  function submit(event, close) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const access = fields.get('access');
    if (member && member.access === access) return close();
    void run(async () => {
      if (member) {
        await productApi(`/workspace/members/${encodeURIComponent(member.id)}`, { method: 'PATCH', body: { access } });
        onChanged(`Updated access for ${member.email}.`);
      } else {
        const { invitation } = await productApi('/workspace/invitations', { method: 'POST', body: { email: fields.get('email').trim(), access } });
        onChanged(`Invitation created for ${invitation.email}.`);
      }
      close();
    });
  }

  return <WorkspaceDialog title={member ? 'Change team access' : 'Invite a team member'} description={member?.email} busy={busy} onClose={onClose}>
    {close => <form className="product-fields" onSubmit={event => submit(event, close)}>
      {!member && <label>Email address<input required autoComplete="off" type="email" name="email" placeholder="teammate@example.com" maxLength={254} data-initial-focus /></label>}
      <TeamAccessField defaultValue={editorAvailable ? member?.access : 'view'} editorAvailable={editorAvailable} />
      {[400, 409, 422].includes(error?.status) && <ProductNotice error={error} />}
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={close}>Cancel</ProductButton>
        <ProductButton type="submit" disabled={busy}>{member ? 'Save access' : 'Send invitation'}</ProductButton>
      </div>
    </form>}
  </WorkspaceDialog>;
}

function ConfirmRemoval({ row, onChanged, onStale, onClose }) {
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);
  const isInvitation = row.status === 'pending' || row.status === 'expired';
  const collection = isInvitation ? 'invitations' : 'members';

  return <WorkspaceDialog title={isInvitation ? 'Cancel this invitation?' : 'Remove this member?'}
    description={isInvitation ? `${row.email} will need a new invitation to join.` : `${row.email} will need a new invitation to regain access.`}
    size="compact" danger busy={busy} onClose={onClose}>
    {close => <>
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={close} data-initial-focus>Go back</ProductButton>
        <ProductButton styleType="danger" disabled={busy} onClick={() => void run(async () => {
          try {
            await productApi(`/workspace/${collection}/${encodeURIComponent(row.id)}`, {
              method: 'DELETE',
              body: isInvitation ? { revision: row.revision } : undefined,
            });
          } catch (failure) {
            if (!isInvitation || ![404, 409].includes(failure.status)) throw failure;
            onStale(failure);
            close();
            return;
          }
          onChanged(isInvitation ? `Invitation canceled for ${row.email}.` : `Removed ${row.email} from the workspace.`);
          close();
        })}>{isInvitation ? 'Cancel invitation' : 'Remove member'}</ProductButton>
      </div>
    </>}
  </WorkspaceDialog>;
}

function InvitationLinkDialog({ row, onClose }) {
  return <WorkspaceDialog title="Copy invitation link" description={row.email} onClose={onClose}>
    {close => <>
      <div className="product-fields">
        <label>Invitation link
          <input readOnly value={row.url} onFocus={event => event.currentTarget.select()} data-initial-focus />
        </label>
      </div>
      <div className="product-actions"><ProductButton styleType="secondary" onClick={close}>Close</ProductButton></div>
    </>}
  </WorkspaceDialog>;
}

function RowActions({ email, actions, busy }) {
  return <div className="product-row-actions" role="group" aria-label={`Actions for ${email}`}>
    {actions.map(({ label, icon, select, danger, disabled, opensDialog }) => (
      <ProductIconButton key={label} icon={icon} label={`${label} (${email})`} danger={danger}
        aria-haspopup={opensDialog ? 'dialog' : undefined} disabled={disabled || busy} onClick={select} />
    ))}
  </div>;
}

export default function TeamPage({ session }) {
  const { workspace, user } = session;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const toast = useToast();
  const action = useProductAction(toast.error);
  const resource = useProductResource('/workspace/members', workspace.id, 10_000);
  const displayDate = useProductDate();
  const canManage = workspace.role === 'owner';
  const canInvite = canManage && session.capabilities?.team;
  const members = resource.data?.members ?? [];
  const invitations = resource.data?.invitations ?? [];
  const activeCount = members.filter(member => member.status !== 'inactive').length;
  const nonOwnerCount = members.filter(member => member.role !== 'owner' && member.status !== 'inactive').length;
  const pendingCount = invitations.filter(invitation => !invitation.expired).length;
  const usedSeats = nonOwnerCount + pendingCount;
  const seatLimit = Math.max(0, workspace.memberLimit - (activeCount - nonOwnerCount));
  const hasOpenSeat = activeCount + pendingCount < workspace.memberLimit;
  const editorAvailable = canInvite && activeCount <= workspace.memberLimit;
  const rows = [
    ...members.map(member => ({ ...member, status: member.status ?? 'active' })),
    ...invitations.map(invitation => ({ ...invitation, status: invitation.expired ? 'expired' : 'pending' })),
  ];
  const query = search.trim().toLowerCase();
  const matches = rows.filter(row => row.email.toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const currentPage = Math.min(page, pages);
  const start = (currentPage - 1) * pageSize;

  function changed(message) {
    toast.success(message);
    resource.reload();
  }

  function openDialog(next) {
    setDialog(next);
  }

  function update(operation) {
    void action.run(operation);
  }

  function actionsFor(row) {
    const cancel = () => openDialog({ kind: 'remove', row });
    if (row.status === 'pending' || row.status === 'expired') {
      return [
        ...(row.url ? [{ label: 'Copy invitation link', icon: Copy, select: () => update(async () => {
          try {
            await navigator.clipboard.writeText(row.url);
            toast.success('Invitation link copied.');
          } catch {
            toast.info('Select and copy the invitation link.');
            openDialog({ kind: 'link', row });
          }
        }) }] : []),
        { label: 'Resend invitation', icon: RefreshCw,
          disabled: !canInvite || (row.expired ? !hasOpenSeat : row.delivery === 'queued'),
          select: () => update(async () => {
            try {
              await productApi(`/workspace/invitations/${encodeURIComponent(row.id)}/resend`, { method: 'POST', body: { revision: row.revision } });
            } catch (failure) {
              if ([404, 409].includes(failure.status)) resource.reload();
              throw failure;
            }
            changed(`Invitation email queued for ${row.email}.`);
          }) },
        { label: 'Cancel invitation', icon: Trash2, danger: true, opensDialog: true, select: cancel },
      ];
    }
    const activate = row.status === 'inactive';
    return [
      ...(editorAvailable || row.access === 'edit' ? [{ label: 'Change access', icon: Pencil, opensDialog: true, select: () => openDialog({ kind: 'access', row }) }] : []),
      { label: activate ? 'Activate member' : 'Deactivate member', icon: activate ? UserCheck : UserMinus, select: () => update(async () => {
        await productApi(`/workspace/members/${encodeURIComponent(row.id)}/activation`, { method: 'PUT', body: { active: activate } });
        changed(`${activate ? 'Activated' : 'Deactivated'} ${row.email}.`);
      }) },
      { label: 'Remove member', icon: Trash2, danger: true, opensDialog: true, select: cancel },
    ];
  }

  return <>
    <ProductSectionHeader title="Team management">Manage access to {workspace.name}.</ProductSectionHeader>
    <section className="team-management" aria-label="Members">
      <div className="team-toolbar">
        <label className="product-search team-search"><Search size={17} aria-hidden="true" />
          <input type="search" maxLength={254} placeholder="Search members…" aria-label="Search members" value={search}
            onChange={event => { setSearch(event.target.value); setPage(1); }} />
        </label>
        {resource.data && canManage && <div className="team-toolbar-actions">
          {(canInvite || usedSeats > 0) && <span className="team-seat-count">{usedSeats.toLocaleString()} / {seatLimit.toLocaleString()} teammate seats</span>}
          {canInvite ? hasOpenSeat
            ? <ProductButton aria-haspopup="dialog" onClick={() => openDialog({ kind: 'invite' })}><Plus size={17} aria-hidden="true" /> Invite member</ProductButton>
            : <ProductLink styleType="secondary" to={workspaceBillingPath('/app/billing', workspace.id, { addons: 'seats' })}>Manage seats</ProductLink>
            : <UpgradeFeatureButton feature="team" workspace={workspace} styleType="primary"><Plus size={17} aria-hidden="true" /> Invite member</UpgradeFeatureButton>}
        </div>}
      </div>
      {resource.loading && <ProductLoading label="Loading members…" />}
      <ProductNotice error={resource.error} />
      {resource.error && <ProductButton styleType="secondary" onClick={resource.reload}>Reload members</ProductButton>}
      {resource.data && <>
        <div className="workspace-table-wrap" role="region" aria-label="Members table" tabIndex={0}>
          <table className="workspace-table team-table" aria-label="Members and pending invitations">
            <thead><tr><th scope="col">Email</th><th scope="col">Access</th><th scope="col">Status</th>{canManage && <th scope="col">Actions</th>}</tr></thead>
            <tbody>
              {matches.slice(start, start + pageSize).map(row => <tr key={`${row.status === 'pending' || row.status === 'expired' ? 'invite' : 'member'}-${row.id}`}>
                <th scope="row">{row.email}{row.id === user.id && <small>You</small>}</th>
                <td>{row.role === 'owner' ? 'Owner' : accessLabel(row.access)}
                  {row.role !== 'owner' && row.access === 'edit' && row.status === 'active' && !session.capabilities?.team && <small>Editing paused on this plan</small>}
                </td>
                <td><span className="product-pill team-member-status" data-status={row.status} data-state={row.status === 'active' ? 'good' : undefined}>{statusLabels[row.status]}</span>
                  {row.status === 'pending' && <small>{deliveryLabels[row.delivery] && <>{deliveryLabels[row.delivery]}<br /></>}Expires {displayDate(row.expiresAt)}</small>}
                  {row.status === 'expired' && <small>Expired {displayDate(row.expiresAt)}</small>}
                </td>
                {canManage && <td>{row.role !== 'owner' && <RowActions email={row.email} actions={actionsFor(row)} busy={action.busy} />}</td>}
              </tr>)}
              {!matches.length && <tr><td className="workspace-table-empty" colSpan={canManage ? 4 : 3}>{query ? 'No matching members.' : 'No members yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
        {pages > 1 && <nav className="product-pagination team-pagination" aria-label="Member pagination">
          <p>{start + 1}–{Math.min(start + pageSize, matches.length)} of {matches.length}</p>
          <ProductButton styleType="secondary" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} aria-hidden="true" /> Previous</ProductButton>
          <ProductButton styleType="secondary" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Next <ChevronRight size={16} aria-hidden="true" /></ProductButton>
        </nav>}
      </>}
    </section>
    {dialog?.kind === 'remove' && <ConfirmRemoval row={dialog.row} onChanged={changed} onStale={failure => {
      toast.error(failure);
      resource.reload();
    }} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'link' && <InvitationLinkDialog row={dialog.row} onClose={() => setDialog(null)} />}
    {['invite', 'access'].includes(dialog?.kind) && <TeamEditor member={dialog.row} editorAvailable={editorAvailable} onChanged={changed} onClose={() => setDialog(null)} />}
  </>;
}
