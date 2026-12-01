import { ArrowDown, ArrowUp, ClipboardList, Copy, Ellipsis, FileText, GripVertical, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { templates } from '../content/catalog.js';
import { planName } from '../content/plans.js';
import { productApi, useProductAction } from './api';
import { useProductDate, ProductButton, ProductCopy, ProductEmpty, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader } from './components';
import RecipientPicker from './RecipientPicker';
import WorkspaceDialog from './WorkspaceDialog';
import { LinkedEmailsDialog, useLinkedAddresses } from './WorkspaceLinkedEmails';
import { useFormReorder } from './useFormReorder';
import './forms-library.css';

const formTypes = {
  contact: 'Contact form',
  feedback: 'Feedback form',
  newsletter: 'Newsletter signup',
  registration: 'Event registration',
  support: 'Support request',
  quote: 'Quote request',
  application: 'Application form',
};
const dateOnlyOptions = { dateStyle: 'medium' };

export function LegacyCreateForm({ canManage }) {
  const [params] = useSearchParams();
  if (!canManage) return <Navigate to="/app/forms" replace />;
  const next = new URLSearchParams(params);
  next.set('new', 'true');
  return <Navigate to={{ pathname: '/app/forms', search: next.toString() }} replace />;
}

function FormRecipients({ recipientEmails, setRecipientEmails, resource, plan, disabled, onManage }) {
  const { data, loading, error, reload } = resource;
  if (loading) return <ProductLoading label="Loading linked emails…" />;
  if (error) {
    return <div><ProductNotice error={error} /><ProductButton styleType="secondary" onClick={reload}>Reload linked emails</ProductButton></div>;
  }
  if (!data) return null;

  const { addresses, recipientLimit } = data;
  return (
    <>
      <RecipientPicker label="Send submissions to" addresses={addresses} value={recipientEmails} onChange={setRecipientEmails}
        limit={recipientLimit} single={recipientLimit === 1} disabled={disabled} onManage={onManage}
        count={{ used: recipientEmails.length, limit: recipientLimit }} />
      <p className="product-field-hint">The {planName(plan)} plan supports {recipientLimit} {recipientLimit === 1 ? 'recipient' : 'recipients'} per form.</p>
    </>
  );
}

function CreateFormDialog({ session, onCreated, onClose, params, workspaceAction, restoreWorkspace }) {
  const template = templates.find((entry) => entry.slug === params.get('template'));
  const type = params.get('type') || params.get('template');
  const suggestedName = template?.title || (Object.hasOwn(formTypes, type) ? formTypes[type] : '');
  const customized = Boolean(suggestedName);
  const [name, setName] = useState(suggestedName);
  const [website, setWebsite] = useState('');
  const [recipientEmails, setRecipientEmails] = useState([session.user.email]);
  const [managingAddresses, setManagingAddresses] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const addresses = useLinkedAddresses(customized ? session.workspace.id : null);
  const { busy, error, run, clearError } = useProductAction();
  const owner = session.workspace.role === 'owner';
  const workspaceChanged = error?.status === 412 || addresses.error?.status === 412;
  const working = busy || workspaceAction.busy;
  const canCreate = !working && !workspaceChanged && Boolean(name.trim()) && (!customized || (addresses.data && recipientEmails.length > 0));

  function updateAddresses(next) {
    addresses.update(next);
    const available = new Set(next.addresses.map(address => address.email));
    setRecipientEmails(current => {
      const selected = current.filter(email => available.has(email));
      return current.length && !selected.length ? [next.defaultEmail] : selected;
    });
  }

  function create(event) {
    event.preventDefault();
    if (!canCreate) return;
    void run(async () => {
      const { form } = await productApi('/forms', {
        method: 'POST',
        body: {
          name: name.trim(), workspace: session.workspace.id, requestId,
          ...(customized && { websiteUrl: website.trim(), recipientEmails, templateSlug: template?.slug }),
        },
      });
      onCreated(form);
    });
  }

  return <>
    <WorkspaceDialog title="Create a form" description={`Create a form in ${session.workspace.name} and get its access key.`} busy={working} onClose={onClose}>
      {(dismiss) => <>
        <ProductNotice error={error} />
        <ProductNotice error={workspaceAction.error} />
        {workspaceChanged && <ProductButton styleType="secondary" disabled={working} onClick={() => restoreWorkspace(() => {
          clearError();
          addresses.reload();
        })}>Restore {session.workspace.name}</ProductButton>}
        <form className="product-fields" onSubmit={create}>
          <label>Form name<input required name="name" data-initial-focus maxLength={100} placeholder="Contact form" value={name} onChange={(event) => setName(event.target.value)} /></label>
          {customized && <>
            <label>Website URL (optional)
              <input name="website" inputMode="url" autoComplete="url" maxLength={2000} placeholder="example.com" value={website} onChange={(event) => setWebsite(event.target.value)} />
              <span className="product-field-hint">You can add this later in form settings. Use <code>localhost</code> for local testing.</span>
            </label>
            <FormRecipients recipientEmails={recipientEmails} setRecipientEmails={setRecipientEmails} resource={addresses}
              plan={session.workspace.plan} disabled={working || workspaceChanged} onManage={owner ? () => setManagingAddresses(true) : undefined} />
            <p className="product-field-hint">New forms store submissions for three years. You can change the storage period in form settings.</p>
          </>}
          <div className="product-actions">
            <ProductButton styleType="secondary" disabled={working} onClick={dismiss}>Cancel</ProductButton>
            <ProductButton type="submit" disabled={!canCreate}>{busy ? 'Creating…' : 'Create form'}</ProductButton>
          </div>
        </form>
      </>}
    </WorkspaceDialog>
    {managingAddresses && <LinkedEmailsDialog session={session} resource={addresses} onChange={updateAddresses} onClose={() => setManagingAddresses(false)} />}
  </>;
}

function ManageFormDialog({ form, operation, error, busy, onClose, onSubmit, workspace, workspaceAction, restoreWorkspace }) {
  const deleting = operation === 'delete';
  const duplicating = operation === 'duplicate';
  const [requestId] = useState(() => duplicating ? crypto.randomUUID() : undefined);
  const [name, setName] = useState(duplicating ? `${form.name.slice(0, 93).toWellFormed()} (copy)` : form.name);
  const title = deleting ? 'Delete form' : duplicating ? 'Duplicate form' : 'Rename form';
  const description = deleting
    ? `Deleting ${form.name} permanently removes its endpoint, submissions, and attachments.`
    : duplicating
      ? `Give the copy of ${form.name} a name. It gets its own access key and a fresh inbox. Connect its integrations separately.`
      : `Update the name shown for ${form.name} in your workspace.`;
  const workspaceChanged = error?.status === 412;
  const working = busy || workspaceAction.busy;
  return (
    <WorkspaceDialog title={title} description={description} size={deleting ? 'compact' : undefined} danger={deleting} busy={working} onClose={onClose}>
      {(dismiss) => <>
        <ProductNotice error={error} />
        <ProductNotice error={workspaceAction.error} />
        {workspaceChanged && <ProductButton styleType="secondary" disabled={working} onClick={() => restoreWorkspace()}>Restore {workspace.name}</ProductButton>}
        <form className="product-fields" onSubmit={(event) => {
          event.preventDefault();
          if (!working && !workspaceChanged && (deleting || name.trim())) onSubmit(name.trim(), requestId);
        }}>
          {!deleting && <label>Form name<input required name="name" data-initial-focus maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></label>}
          <div className="product-actions">
            <ProductButton styleType="secondary" disabled={working} onClick={dismiss} data-initial-focus={deleting || undefined}>Cancel</ProductButton>
            <ProductButton styleType={deleting ? 'danger' : 'primary'} type="submit" disabled={working || workspaceChanged || (!deleting && !name.trim())}>{busy ? 'Saving…' : title}</ProductButton>
          </div>
        </form>
      </>}
    </WorkspaceDialog>
  );
}

function FormActions({ form, open, busy, setOpen, previous, next, onAction, onMove, canDelete }) {
  const container = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const openAtEnd = useRef(false);
  const controls = useId();

  function availableItems() {
    return [...(menu.current?.querySelectorAll('button[role="menuitem"]:not(:disabled)') ?? [])];
  }

  useLayoutEffect(() => {
    if (!open) return;
    availableItems().at(openAtEnd.current ? -1 : 0)?.focus();
    openAtEnd.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event) {
      if (!container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open, setOpen]);

  function select(action) {
    trigger.current?.focus();
    onAction(action);
  }

  function move(target, placement) {
    trigger.current?.focus();
    onMove(target, placement);
  }

  function keys(event) {
    const { key } = event;
    if (!open) {
      if (busy || event.target !== trigger.current || (key !== 'ArrowDown' && key !== 'ArrowUp')) return;
      event.preventDefault();
      openAtEnd.current = key === 'ArrowUp';
      setOpen(true);
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    if (key === 'Tab') {
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    const items = availableItems();
    const index = items.indexOf(event.target);
    let target;
    if (key === 'ArrowDown') target = items[(index + 1) % items.length];
    else if (key === 'ArrowUp') target = index <= 0 ? items.at(-1) : items[index - 1];
    else if (key === 'Home') target = items[0];
    else if (key === 'End') target = items.at(-1);
    else if (/^[a-z]$/i.test(key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const fromNext = [...items.slice(index + 1), ...items.slice(0, index + 1)];
      target = fromNext.find(item => item.textContent.trimStart().toLowerCase().startsWith(key.toLowerCase()));
    }
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  return (
    <div className="product-library-menu" ref={container}
      onBlur={event => {
        if (open && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={keys}>
      <button className="product-icon-button" type="button" aria-haspopup="menu" aria-disabled={busy} aria-expanded={open} aria-controls={open ? controls : undefined}
        aria-label={`More actions for ${form.name}`} ref={trigger} onClick={() => { if (!busy) setOpen(!open); }}><Ellipsis size={20} aria-hidden="true" /></button>
      {open && <div id={controls} ref={menu} className="product-library-menu-panel" role="menu" aria-label={`Actions for ${form.name}`}>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select('star')}><Star size={16} aria-hidden="true" /> {form.starred ? 'Unstar' : 'Star'}</button>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select('rename')}><Pencil size={16} aria-hidden="true" /> Rename</button>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select('duplicate')}><Copy size={16} aria-hidden="true" /> Duplicate</button>
        {(previous || next) && <>
          <button type="button" role="menuitem" tabIndex={-1} disabled={!previous} onClick={() => move(previous.id, 'before')}><ArrowUp size={16} aria-hidden="true" /> Move up</button>
          <button type="button" role="menuitem" tabIndex={-1} disabled={!next} onClick={() => move(next.id, 'after')}><ArrowDown size={16} aria-hidden="true" /> Move down</button>
        </>}
        {canDelete && <button type="button" role="menuitem" tabIndex={-1} className="product-library-menu-delete" onClick={() => select('delete')}><Trash2 size={16} aria-hidden="true" /> Delete</button>}
      </div>}
    </div>
  );
}

export default function FormsLibrary({ session, onSession, onChanged, formsResource: resource }) {
  const dateOnly = useProductDate(dateOnlyOptions);
  const canManage = session.workspace.canManageForms;
  const canDelete = session.workspace.role === 'owner';
  const navigate = useNavigate();
  const { state: locationState } = useLocation();
  const [params, setParams] = useSearchParams();
  const workspace = session.workspace;
  const workspaceQuery = new URLSearchParams({ workspace: workspace.id }).toString();
  const action = useProductAction();
  const workspaceAction = useProductAction();
  const [formsOverride, setForms] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [menuId, setMenuId] = useState(null);
  const [message, setMessage] = useState('');
  const [copiedForm, setCopiedForm] = useState(null);
  const creating = canManage && params.get('new') === 'true';
  const forms = formsOverride ?? resource.data?.forms ?? [];
  const order = useFormReorder(forms, action.busy, () => setMenuId(null), reorder);

  function createDialog(open) {
    workspaceAction.clearError();
    if (!open && (locationState?.openedCreateForm || locationState?.openedFromFormsLibrary)) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    if (open) {
      next.set('new', 'true');
    } else {
      for (const key of ['new', 'template', 'type']) next.delete(key);
    }
    setParams(next, { replace: !open, preventScrollReset: true, state: open ? { openedCreateForm: true } : null });
  }

  function closeDialog() {
    setDialog(null);
    action.clearError();
    workspaceAction.clearError();
  }

  function restoreWorkspace(onRestored) {
    void workspaceAction.run(async () => {
      const next = await productApi('/workspace/switch', { method: 'POST', body: { id: workspace.id } });
      onSession(next);
      setForms(null);
      resource.reload();
      action.clearError();
      onRestored?.();
    });
  }

  function mutate(form, operation, name, requestId) {
    setMessage('');
    setCopiedForm(null);
    void action.run(async () => {
      const path = `/forms/${form.id}`;
      if (operation === 'delete') {
        await productApi(path, { method: 'DELETE' });
        setForms((current) => (current ?? forms).filter((entry) => entry.id !== form.id));
        setMessage(`Deleted ${form.name}.`);
      } else if (operation === 'duplicate') {
        const result = await productApi(`${path}/duplicate`, { method: 'POST', body: { name, workspace: workspace.id, requestId } });
        setForms(current => {
          const listed = current ?? forms;
          return listed.some(entry => entry.id === result.form.id)
            ? listed.map(entry => entry.id === result.form.id ? result.form : entry)
            : [result.form, ...listed];
        });
        setCopiedForm(result.form.id);
        setMessage(`Created ${result.form.name}.`);
      } else {
        const body = operation === 'rename' ? { name } : { starred: !form.starred };
        const result = await productApi(path, { method: 'PATCH', body });
        setForms((current) => (current ?? forms).map((entry) => entry.id === form.id ? result.form : entry));
        setMessage(operation === 'rename' ? `Renamed to ${result.form.name}.` : `${result.form.starred ? 'Starred' : 'Unstarred'} ${form.name}.`);
      }
      closeDialog();
      onChanged();
    });
  }

  function selectAction(form, operation) {
    setMenuId(null);
    action.clearError();
    if (operation === 'star') mutate(form, operation);
    else setDialog({ form, operation });
  }

  function reorder(formId, relativeTo, placement, handle) {
    setMenuId(null);
    if (!formId || formId === relativeTo || action.busy) return;
    setMessage('');
    setCopiedForm(null);
    void action.run(async () => {
      const { forms: refreshed } = await productApi(`/forms/${formId}/reorder`, { method: 'POST', body: { relativeTo, placement } });
      setForms(refreshed);
      const position = refreshed.findIndex((entry) => entry.id === formId);
      if (position !== -1) setMessage(`Moved ${refreshed[position].name} to position ${position + 1}.`);
      onChanged();
      if (handle) window.requestAnimationFrame(() => {
        if (handle.isConnected && (document.activeElement === document.body || document.activeElement === handle)) {
          handle.focus({ preventScroll: true });
        }
      });
    });
  }

  const add = canManage ? <ProductButton onClick={() => createDialog(true)}><Plus size={19} aria-hidden="true" /> New form</ProductButton> : null;
  return (
    <>
      <ProductSectionHeader title="Forms" action={add}>Manage your form endpoints, inboxes, and settings.</ProductSectionHeader>
      {params.get('google-sheets') === 'restart' && <p className="product-inline-note" role="status">Google Sheets setup ended. Open the form you wanted to connect and restart setup in Integrations.</p>}
      <ProductNotice error={dialog ? null : action.error}>
        {message && <>{message}{copiedForm && <> <Link className="product-breadcrumb" to={`/app/forms/${copiedForm}/setup?${workspaceQuery}`}>Open copy setup</Link></>}</>}
      </ProductNotice>
      {resource.loading && <ProductLoading label="Loading your forms…" />}
      {resource.error && <section className="product-panel">
        <ProductNotice error={workspaceAction.error || resource.error} />
        {resource.error.status === 409
          ? <ProductButton styleType="secondary" disabled={workspaceAction.busy} onClick={() => restoreWorkspace()}>Restore {workspace.name}</ProductButton>
          : <ProductButton styleType="secondary" onClick={resource.reload}>Try again</ProductButton>}
      </section>}
      {resource.data && (forms.length ? (
        <section className="product-panel product-library-panel" aria-labelledby="product-library-heading">
          <div className="product-library-heading"><h2 id="product-library-heading">All forms</h2><span className="product-pill">{forms.length.toLocaleString()}</span></div>
          {canManage && forms.length > 1 && <>
            <p id={order.helpId} className="product-library-screen-reader">Drag the handle or press Space to pick up a form. Use the arrow keys to move it, Space to drop it, or Escape to cancel.</p>
            <div role="status" className="product-library-screen-reader">{order.announcement}</div>
          </>}
          <table className="product-library-table" ref={order.table} role="table" aria-labelledby="product-library-heading">
            <thead role="rowgroup"><tr role="row">
              <th role="columnheader" scope="col">Form name</th>
              <th role="columnheader" scope="col">Created</th>
              <th role="columnheader" scope="col">Submissions</th>
              <th role="columnheader" scope="col">Status</th>
              <th role="columnheader" scope="col">Actions</th>
            </tr></thead>
            <tbody role="rowgroup">
              {forms.map((form, index) => (
                <tr role="row" key={form.id} data-form-row={form.id}
                  data-dragging={order.preview?.id === form.id || undefined}
                  data-drop-target={order.preview?.target?.id === form.id ? order.preview.target.placement : undefined}>
                  <th role="rowheader" scope="row" className="product-library-table-name">
                    <div className="product-library-identity">
                      {canManage && forms.length > 1 && <button className="product-library-drag" type="button" title="Reorder form"
                        {...order.handleProps(form, index)}><GripVertical size={18} aria-hidden="true" /></button>}
                      <span className="product-icon-tile" data-color="lavender"><FileText size={19} aria-hidden="true" /></span>
                      <div>
                        <Link className="product-record-link" to={`/app/forms/${form.id}/submissions`}>{form.name}</Link>
                        {form.starred && <Star className="product-library-star" size={15} role="img" aria-label="Starred" />}
                        {(form.websiteUrl || form.domains?.length > 0) && <p>{form.websiteUrl || form.domains.join(', ')}</p>}
                        <div className="product-library-form-key">
                          <code aria-label="Public access key">{form.accessKey}</code>
                          <ProductCopy value={form.accessKey} label="Copy key" />
                        </div>
                      </div>
                    </div>
                  </th>
                  <td role="cell"><span className="product-library-mobile-label" aria-hidden="true">Created</span><time dateTime={form.createdAt}>{dateOnly(form.createdAt)}</time></td>
                  <td role="cell"><span className="product-library-mobile-label" aria-hidden="true">Submissions</span>{Number(form.submissionCount ?? 0).toLocaleString()}</td>
                  <td role="cell"><span className="product-library-mobile-label" aria-hidden="true">Status</span><span className="product-pill" data-state={form.active ? 'good' : 'neutral'}>{form.active ? 'Active' : 'Paused'}</span></td>
                  <td role="cell"><div className="product-library-row-actions">
                    <ProductLink styleType="secondary" to={`/app/forms/${form.id}/${canManage ? 'settings' : 'submissions'}`} aria-label={`${canManage ? 'Manage' : 'Open'} ${form.name}`}>{canManage ? 'Manage' : 'Open'}</ProductLink>
                    {canManage && <FormActions form={form} open={menuId === form.id} busy={action.busy} setOpen={(open) => setMenuId(open ? form.id : null)} canDelete={canDelete}
                      previous={forms[index - 1]} next={forms[index + 1]}
                      onAction={(operation) => selectAction(form, operation)} onMove={(target, placement) => reorder(form.id, target, placement)} />}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <section className="product-panel">
          <ProductEmpty icon={ClipboardList} heading={canManage ? 'Create your first form' : 'No forms in this workspace'} action={add}>
            {canManage ? 'Connect a form on your website so replies land in your inbox.' : 'A workspace owner or form editor can create a form for the team.'}
          </ProductEmpty>
        </section>
      ))}
      {creating && <CreateFormDialog key={params.toString()} session={session} params={params} onClose={() => createDialog(false)}
        workspaceAction={workspaceAction} restoreWorkspace={restoreWorkspace}
        onCreated={(form) => {
          onChanged();
          navigate(`/app/forms/${form.id}/setup?${workspaceQuery}`, { replace: true });
        }} />}
      {dialog && <ManageFormDialog key={`${dialog.form.id}-${dialog.operation}`} {...dialog} busy={action.busy} error={action.error} onClose={closeDialog}
        workspace={workspace} workspaceAction={workspaceAction} restoreWorkspace={restoreWorkspace}
        onSubmit={(name, requestId) => mutate(dialog.form, dialog.operation, name, requestId)} />}
    </>
  );
}
