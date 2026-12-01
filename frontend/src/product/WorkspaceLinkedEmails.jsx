import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { planName } from '../content/plans';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductConfirm, ProductIconButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { workspaceBillingPath } from './billing-workspace';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './workspace-settings.css';

const addressPath = '/workspace/notification-addresses';

function workspaceAddressPath(workspaceId, suffix = '') {
  return `${addressPath}${suffix}?${new URLSearchParams({ workspace: workspaceId })}`;
}

export function useLinkedAddresses(workspaceId) {
  const resource = useProductResource(workspaceId ? workspaceAddressPath(workspaceId) : null, workspaceId);
  const [snapshot, setSnapshot] = useState(null);
  return {
    ...resource,
    data: snapshot?.workspaceId === workspaceId ? snapshot.data : resource.data,
    reload() {
      setSnapshot(null);
      resource.reload();
    },
    update: data => setSnapshot({ workspaceId, data }),
  };
}

function LinkAddressDialog({ workspaceId, pending, onChange, onClose }) {
  const [email, setEmail] = useState(pending?.email ?? '');
  const [challenge, setChallenge] = useState(pending ?? null);
  const [operation, setOperation] = useState(null);
  const formatDate = useProductDate();
  const toast = useToast();
  const action = useProductAction(error => {
    if (![400, 401, 409, 422].includes(error.status)) toast.error(error);
  });
  const codeInput = useRef(null);
  const recipient = challenge?.email;
  const revision = challenge?.removalRevision;
  const sending = action.busy && operation === 'request';
  const verifying = action.busy && operation === 'verify';

  useEffect(() => {
    if (recipient) codeInput.current?.focus();
  }, [recipient, revision]);

  function requestCode(target) {
    setOperation('request');
    void action.run(async () => {
      const { devCode, ...next } = await productApi(workspaceAddressPath(workspaceId, '/request'), { method: 'POST', body: { email: target } });
      const activeRequest = next.pending.find(address => address.email === target);
      setChallenge({ ...activeRequest, email: target, devCode });
      onChange(next);
      toast.success('Verification code sent.');
    });
  }

  function submit(event, close) {
    event.preventDefault();
    if (!challenge) {
      requestCode(email.trim().toLowerCase());
      return;
    }
    const code = new FormData(event.currentTarget).get('code');
    setOperation('verify');
    void action.run(async () => {
      const next = await productApi(workspaceAddressPath(workspaceId, '/verify'), { method: 'POST', body: { email: challenge.email, code } });
      onChange(next, `${challenge.email} was verified and can now receive submissions.`);
      close();
    });
  }

  return (
    <WorkspaceDialog
      title={challenge ? 'Verify email address' : 'Link an email address'}
      description={challenge ? `Enter the six-digit code sent to ${challenge.email}.` : 'You can select this address as a form recipient after verification.'}
      onClose={onClose}
      busy={action.busy}
    >
      {close => (
        <form className="product-fields" onSubmit={event => submit(event, close)}>
          {challenge ? (
            <>
              <label>Verification code<input ref={codeInput} key={revision ?? 'code'} name="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} data-initial-focus /></label>
              {challenge.expiresAt && <p className="product-field-hint">Code expires <time dateTime={challenge.expiresAt}>{formatDate(challenge.expiresAt)}</time>.</p>}
              {challenge.devCode && <p className="product-dev-code">Local development code <strong>{challenge.devCode}</strong></p>}
            </>
          ) : <label>Email address<input key="email" type="email" autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} placeholder="inbox@example.com" data-initial-focus /></label>}
          {[400, 401, 409, 422].includes(action.error?.status) && <ProductNotice error={action.error} />}
          <div className="product-actions">
            {challenge && <ProductButton styleType="text" className="product-workspace-resend" disabled={action.busy} onClick={() => requestCode(challenge.email)}>{sending ? 'Sending…' : 'Resend code'}</ProductButton>}
            <ProductButton styleType="secondary" disabled={action.busy} onClick={close}>Cancel</ProductButton>
            <ProductButton type="submit" disabled={action.busy}>{challenge ? verifying ? 'Verifying…' : 'Verify email' : sending ? 'Sending…' : 'Send code'}</ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}

function RemoveAddress({ workspaceId, address, pending, onChange }) {
  const toast = useToast();
  const action = useProductAction(toast.error);
  const label = pending ? 'Cancel request' : 'Remove email';
  const path = workspaceAddressPath(workspaceId);

  function remove() {
    return action.run(async () => {
      const { email, removalRevision: revision } = address;
      if (!revision) {
        onChange(await productApi(path), '', { restoreFocus: true });
        toast.info('Review the current address status and try again.');
        return;
      }
      try {
        const next = await productApi(path, { method: 'DELETE', body: { email, revision } });
        onChange(next, pending ? 'Verification request cancelled.' : 'Linked email removed.');
      } catch (error) {
        if (error.status !== 409) throw error;
        onChange(await productApi(path), '', { restoreFocus: true });
        toast.error(error);
      }
    });
  }

  return (
    <ProductConfirm
      title={pending ? 'Cancel email verification?' : 'Remove this linked email?'}
      description={pending ? `The verification code for ${address.email} will expire.` : `${address.email} will stop receiving new and pending submission emails.`}
      confirmText={label}
      triggerIcon={Trash2}
      triggerLabel={pending ? `Cancel verification for ${address.email}` : `Remove ${address.email}`}
      onConfirm={remove}
      busy={action.busy}
    />
  );
}

function LinkedEmailManager({ session, resource, onChange, children }) {
  const { workspace, capabilities } = session;
  const canManage = workspace.role === 'owner';
  const workspaceId = workspace.id;
  const canAddCapacity = workspace.hasSubscription && ['pro', 'business'].includes(workspace.plan) &&
    capabilities?.billing && capabilities.capacityCheckout?.includes('linkedAddresses');
  const { data, error, loading, reload } = resource;
  const [dialog, setDialog] = useState(null);
  const toast = useToast();
  const tableRegion = useRef(null);
  const formatDate = useProductDate();
  const linked = data?.addresses.filter(address => !address.member).length ?? 0;
  const occupied = linked + (data?.pending.length ?? 0);
  const full = data && occupied >= data.linkedLimit;

  function changed(next, message = '', { restoreFocus = false } = {}) {
    onChange(next);
    if (message) toast.success(message);
    if (restoreFocus) window.requestAnimationFrame(() => {
      const region = tableRegion.current;
      if (region && region.ownerDocument.activeElement === region.ownerDocument.body) region.focus({ preventScroll: true });
    });
  }

  const content = <>
    {!canManage && <p className="product-inline-note">The workspace owner manages linked addresses.</p>}
    {data && <div className="linked-emails-toolbar">
      <p>{occupied.toLocaleString()} of {data.linkedLimit.toLocaleString()} linked email slots in use</p>
      {canManage && !full && <ProductButton aria-haspopup="dialog" onClick={() => setDialog({})}><Plus size={17} aria-hidden="true" /> Add email</ProductButton>}
    </div>}
    {loading && <ProductLoading label="Loading linked addresses…" />}
    <ProductNotice error={error} />
    {error && <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>}
    {data && (
      <>
        <div className="workspace-table-wrap" ref={tableRegion} role="region" aria-label="Email table" tabIndex={0}>
          <table className="workspace-table linked-emails-table" aria-label="Recipient addresses">
            <thead><tr><th scope="col">Email</th><th scope="col">Status</th>{canManage && <th scope="col">Actions</th>}</tr></thead>
            <tbody>
              {data.addresses.map(address => <tr key={address.email}>
                <th scope="row">{address.email}<small>{address.email === data.defaultEmail ? 'Primary email' : address.member ? 'Team member' : 'Linked email'}</small></th>
                <td><span className="product-pill" data-state="good">Verified</span></td>
                {canManage && <td>{!address.member && <div className="product-row-actions"><RemoveAddress workspaceId={workspaceId} address={address} onChange={changed} /></div>}</td>}
              </tr>)}
              {data.pending.map(address => <tr key={address.email}>
                <th scope="row">{address.email}</th>
                <td><span className="product-pill linked-email-pending">Pending verification</span>
                  <small className="linked-email-expiration">Expires <time dateTime={address.expiresAt}>{formatDate(address.expiresAt)}</time></small>
                </td>
                {canManage && <td><div className="product-row-actions">
                  <ProductIconButton icon={KeyRound} label={`Enter verification code for ${address.email}`} aria-haspopup="dialog" onClick={() => setDialog({ pending: address })} />
                  <RemoveAddress workspaceId={workspaceId} address={address} pending onChange={changed} />
                </div></td>}
              </tr>)}
              {!data.addresses.length && !data.pending.length && <tr><td className="workspace-table-empty" colSpan={canManage ? 3 : 2}>No recipient addresses.</td></tr>}
            </tbody>
          </table>
        </div>
        {full && canManage && <div className="product-workspace-callout">
          <p>You’ve reached the linked-email limit on the {planName(workspace.plan)} plan.</p>
          {canAddCapacity ? <ProductLink styleType="secondary" to={workspaceBillingPath('/app/billing', workspaceId, { addons: 'linkedAddresses' })}>Add linked email slots</ProductLink>
            : <UpgradeFeatureButton feature="linked-emails" workspace={workspace} minimum={occupied + 1} />}
        </div>}
      </>
    )}
  </>;

  return <>
    {children(content)}
    {dialog && <LinkAddressDialog workspaceId={workspaceId} pending={dialog.pending} onChange={changed} onClose={() => setDialog(null)} />}
  </>;
}

export function LinkedEmailsPage({ session }) {
  const resource = useLinkedAddresses(session.workspace.role === 'owner' ? session.workspace.id : null);
  return <LinkedEmailManager session={session} resource={resource} onChange={resource.update}>
    {content => <>
      <ProductSectionHeader title="Linked emails">
        Manage which addresses can receive form submissions in {session.workspace.name}.
      </ProductSectionHeader>
      {content}
    </>}
  </LinkedEmailManager>;
}

export function LinkedEmailsDialog({ session, resource, onChange, onClose }) {
  return <LinkedEmailManager session={session} resource={resource} onChange={onChange}>
    {content => <WorkspaceDialog title="Manage linked emails" size="medium" onClose={onClose}
      description="Verify an address to make it available as a recipient for this form."
      footer={close => <ProductButton styleType="secondary" onClick={close}>Done</ProductButton>}>
      {() => content}
    </WorkspaceDialog>}
  </LinkedEmailManager>;
}
