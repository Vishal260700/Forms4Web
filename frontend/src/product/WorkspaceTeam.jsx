import { ChevronLeft, ChevronRight, Copy, Ellipsis, Pencil, Plus, RefreshCw, Search, Trash2, UserCheck, UserMinus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './workspace-team.css';

const pageSize = 10;
const deliveryLabels = {
  queued: 'Email queued',
  delivered: 'Accepted by email provider',
  failed: 'Email could not be sent',
  captured: 'Link ready',
};
const statusLabels = { active: 'Active', inactive: 'Inactive', pending: 'Pending invite' };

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
  const { busy, error, run } = useProductAction();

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
      <ProductNotice error={error} />
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={close}>Cancel</ProductButton>
        <ProductButton type="submit" disabled={busy}>{member ? 'Save access' : 'Send invitation'}</ProductButton>
      </div>
    </form>}
  </WorkspaceDialog>;
}

function ConfirmRemoval({ row, onChanged, onClose }) {
  const { busy, error, run } = useProductAction();
  const pending = row.status === 'pending';
  const collection = pending ? 'invitations' : 'members';

  return <WorkspaceDialog title={pending ? 'Cancel this invitation?' : 'Remove this member?'}
    description={pending ? `${row.email} will need a new invitation to join.` : `${row.email} will need a new invitation to regain access.`}
    busy={busy} onClose={onClose}>
    {close => <>
      <ProductNotice error={error} />
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={close} data-initial-focus>Go back</ProductButton>
        <ProductButton styleType="danger" disabled={busy} onClick={() => void run(async () => {
          await productApi(`/workspace/${collection}/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
          onChanged(pending ? `Invitation canceled for ${row.email}.` : `Removed ${row.email} from the workspace.`);
          close();
        })}>{pending ? 'Cancel invitation' : 'Remove member'}</ProductButton>
      </div>
    </>}
  </WorkspaceDialog>;
}

function positionActions(trigger, menu) {
  const { top, right, bottom } = trigger.getBoundingClientRect();
  const below = window.innerHeight - bottom;
  const above = below < 152 && top > below;
  Object.assign(menu.style, {
    top: above ? 'auto' : `${bottom + 4}px`,
    bottom: above ? `${window.innerHeight - top + 4}px` : 'auto',
    maxHeight: `${(above ? top : below) - 12}px`,
  });
  menu.style.setProperty('--team-action-right', `${window.innerWidth - right}px`);
}

function RowActions({ email, actions, busy }) {
  const controls = useId();
  const menu = useRef(null);

  return <>
    <button type="button" className="product-icon-button team-actions-trigger" aria-label={`Actions for ${email}`}
      disabled={busy} popoverTarget={controls} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        positionActions(event.currentTarget, menu.current);
      }}><Ellipsis size={20} aria-hidden="true" /></button>
    <div id={controls} className="team-action-popover" ref={menu} popover="auto" role="group" aria-label={`Actions for ${email}`}
      onToggle={event => {
        if (event.currentTarget.matches(':popover-open')) event.currentTarget.querySelector('button:enabled')?.focus({ preventScroll: true });
      }}>
      {actions.map(({ label, icon: Icon, select, danger, disabled }) => (
        <button key={label} type="button" className="product-nav-link" data-danger={danger || undefined} disabled={disabled || busy}
          onClick={() => { menu.current.hidePopover(); select(); }}><Icon size={16} aria-hidden="true" />{label}</button>
      ))}
    </div>
  </>;
}

export default function TeamPage({ session }) {
  const { workspace, user } = session;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const action = useProductAction();
  const resource = useProductResource('/workspace/members', workspace.id, 10_000);
  const table = useRef(null);
  const displayDate = useProductDate();
  const canManage = workspace.role === 'owner';
  const canInvite = canManage && session.capabilities?.team;
  const members = resource.data?.members ?? [];
  const invitations = resource.data?.invitations ?? [];
  const activeCount = members.filter(member => member.status !== 'inactive').length;
  const nonOwnerCount = members.filter(member => member.role !== 'owner' && member.status !== 'inactive').length;
  const usedSeats = nonOwnerCount + invitations.length;
  const seatLimit = Math.max(0, workspace.memberLimit - (activeCount - nonOwnerCount));
  const hasOpenSeat = activeCount + invitations.length < workspace.memberLimit;
  const editorAvailable = canInvite && activeCount <= workspace.memberLimit;
  const rows = [
    ...members.map(member => ({ ...member, status: member.status ?? 'active' })),
    ...invitations.map(invitation => ({ ...invitation, status: 'pending' })),
  ];
  const query = search.trim().toLowerCase();
  const matches = rows.filter(row => row.email.toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const currentPage = Math.min(page, pages);
  const start = (currentPage - 1) * pageSize;

  useEffect(() => {
    function alignOnMove(event) {
      const open = table.current?.querySelector('.team-action-popover:popover-open');
      if (!open || (event.target instanceof Node && open.contains(event.target))) return;
      const trigger = open.parentElement.querySelector('.team-actions-trigger');
      const { top, bottom, left, right } = trigger.getBoundingClientRect();
      if (bottom <= 0 || top >= window.innerHeight || right <= 0 || left >= window.innerWidth) open.hidePopover();
      else positionActions(trigger, open);
    }
    document.addEventListener('scroll', alignOnMove, true);
    window.addEventListener('resize', alignOnMove);
    return () => {
      document.removeEventListener('scroll', alignOnMove, true);
      window.removeEventListener('resize', alignOnMove);
    };
  }, []);

  function changed(message) {
    setNotice(message);
    resource.reload();
  }

  function openDialog(next) {
    setNotice('');
    action.clearError();
    setDialog(next);
  }

  function update(operation) {
    setNotice('');
    void action.run(operation);
  }

  function actionsFor(row) {
    const cancel = () => openDialog({ kind: 'remove', row });
    if (row.status === 'pending') {
      return [
        { label: 'Copy invitation link', icon: Copy, select: () => update(async () => {
          await navigator.clipboard.writeText(row.url);
          setNotice('Invitation link copied.');
        }) },
        { label: 'Resend invitation', icon: RefreshCw, disabled: row.delivery === 'queued', select: () => update(async () => {
          await productApi('/workspace/invitations', { method: 'POST', body: { email: row.email, access: row.access } });
          changed(`Invitation renewed for ${row.email}.`);
        }) },
        { label: 'Cancel invitation', icon: Trash2, danger: true, select: cancel },
      ];
    }
    const activate = row.status === 'inactive';
    return [
      ...(editorAvailable || row.access === 'edit' ? [{ label: 'Change access', icon: Pencil, select: () => openDialog({ kind: 'access', row }) }] : []),
      { label: activate ? 'Activate member' : 'Deactivate member', icon: activate ? UserCheck : UserMinus, select: () => update(async () => {
        await productApi(`/workspace/members/${encodeURIComponent(row.id)}/activation`, { method: 'PUT', body: { active: activate } });
        changed(`${activate ? 'Activated' : 'Deactivated'} ${row.email}.`);
      }) },
      { label: 'Remove member', icon: Trash2, danger: true, select: cancel },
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
            : <ProductLink styleType="secondary" to="/app/billing">Manage seats</ProductLink>
            : <UpgradeFeatureButton feature="team">Upgrade to invite</UpgradeFeatureButton>}
        </div>}
      </div>
      {resource.loading && <ProductLoading label="Loading members…" />}
      <ProductNotice error={action.error || resource.error}>{notice}</ProductNotice>
      {resource.error && <ProductButton styleType="secondary" onClick={resource.reload}>Reload members</ProductButton>}
      {resource.data && <>
        <div className="workspace-table-wrap" ref={table} role="region" aria-label="Members table" tabIndex={0}>
          <table className="workspace-table team-table" aria-label="Members and pending invitations">
            <thead><tr><th scope="col">Email</th><th scope="col">Access</th><th scope="col">Status</th>{canManage && <th scope="col">Actions</th>}</tr></thead>
            <tbody>
              {matches.slice(start, start + pageSize).map(row => <tr key={`${row.status === 'pending' ? 'invite' : 'member'}-${row.id}`}>
                <th scope="row">{row.email}{row.id === user.id && <small>You</small>}</th>
                <td>{row.role === 'owner' ? 'Owner' : accessLabel(row.access)}
                  {row.role !== 'owner' && row.access === 'edit' && row.status === 'active' && !session.capabilities?.team && <small>Editing paused on this plan</small>}
                </td>
                <td><span className="product-pill team-member-status" data-status={row.status} data-state={row.status === 'active' ? 'good' : undefined}>{statusLabels[row.status]}</span>
                  {row.status === 'pending' && <small>{deliveryLabels[row.delivery] && <>{deliveryLabels[row.delivery]}<br /></>}Expires {displayDate(row.expiresAt)}</small>}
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
    {dialog?.kind === 'remove' && <ConfirmRemoval row={dialog.row} onChanged={changed} onClose={() => setDialog(null)} />}
    {dialog && dialog.kind !== 'remove' && <TeamEditor member={dialog.row} editorAvailable={editorAvailable} onChanged={changed} onClose={() => setDialog(null)} />}
  </>;
}
