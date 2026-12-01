import { BadgeCheck, Clock, Mail, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { planName } from '../content/plans';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductConfirm, ProductLoading, ProductNotice, ProductSectionHeader } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './workspace-settings.css';

const addressPath = '/workspace/notification-addresses';

export function useLinkedAddresses(workspaceId) {
  const resource = useProductResource(workspaceId ? addressPath : null, workspaceId);
  const [snapshot, setSnapshot] = useState(null);
  return {
    ...resource,
    data: snapshot?.workspaceId === workspaceId ? snapshot.data : resource.data,
    update: data => setSnapshot({ workspaceId, data }),
  };
}

function LinkAddressDialog({ pending, onChange, onClose }) {
  const [email, setEmail] = useState(pending ?? '');
  const [challenge, setChallenge] = useState(pending ? { email: pending } : null);
  const action = useProductAction();
  const codeInput = useRef(null);
  const recipient = challenge?.email;

  useEffect(() => {
    if (recipient) codeInput.current?.focus();
  }, [recipient]);

  function requestCode(target) {
    void action.run(async () => {
      const { devCode, ...next } = await productApi(`${addressPath}/request`, { method: 'POST', body: { email: target } });
      setChallenge({ email: target, devCode });
      onChange(next);
    });
  }

  function submit(event, close) {
    event.preventDefault();
    if (!challenge) {
      requestCode(email.trim().toLowerCase());
      return;
    }
    const code = new FormData(event.currentTarget).get('code');
    void action.run(async () => {
      const next = await productApi(`${addressPath}/verify`, { method: 'POST', body: { email: challenge.email, code } });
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
              <label>Verification code<input ref={codeInput} key="code" name="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} data-initial-focus /></label>
              {challenge.devCode && <p className="product-dev-code">Local development code <strong>{challenge.devCode}</strong></p>}
            </>
          ) : <label>Email address<input key="email" type="email" autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} placeholder="inbox@example.com" data-initial-focus /></label>}
          <ProductNotice error={action.error} />
          <div className="product-actions">
            {challenge && <ProductButton styleType="text" className="product-workspace-resend" disabled={action.busy} onClick={() => requestCode(challenge.email)}>Resend code</ProductButton>}
            <ProductButton styleType="secondary" disabled={action.busy} onClick={close}>Cancel</ProductButton>
            <ProductButton type="submit" disabled={action.busy}>{action.busy ? (challenge ? 'Verifying…' : 'Sending…') : (challenge ? 'Verify email' : 'Send code')}</ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}

function RemoveAddress({ address, pending, onChange }) {
  const action = useProductAction();
  const label = pending ? 'Cancel request' : 'Remove email';

  function remove() {
    return action.run(async () => {
      const next = await productApi(addressPath, { method: 'DELETE', body: { email: address } });
      onChange(next, pending ? 'Verification request cancelled.' : 'Linked email removed.');
    });
  }

  return (
    <ProductConfirm
      title={pending ? 'Cancel email verification?' : 'Remove this linked email?'}
      description={pending ? `The verification code for ${address} will expire.` : `${address} will stop receiving new and pending submission emails.`}
      confirmText={label}
      onConfirm={remove}
      busy={action.busy}
      error={action.error}
    />
  );
}

function LinkedEmailManager({ session, resource, onChange, children }) {
  const canManage = session.workspace.role === 'owner';
  const { data, error, loading, reload } = resource;
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const linked = data?.addresses.filter(address => !address.member).length ?? 0;
  const occupied = linked + (data?.pending.length ?? 0);
  const full = data && occupied >= data.linkedLimit;

  function changed(next, message = '') {
    onChange(next);
    setNotice(message);
  }

  const capacity = data && <p>{occupied.toLocaleString()} of {data.linkedLimit.toLocaleString()} linked email slots in use</p>;
  const add = canManage && data && !full && <ProductButton aria-haspopup="dialog" onClick={() => setDialog({})}><Plus size={17} aria-hidden="true" /> Link an email</ProductButton>;
  const list = <>
    {!canManage && <p className="product-inline-note">The workspace owner manages linked addresses.</p>}
    {loading && <ProductLoading label="Loading linked addresses…" />}
    <ProductNotice error={error}>{notice}</ProductNotice>
    {error && <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>}
    {data && (
      <>
        <ul className="product-team-list product-account-list">
          {data.addresses.map(address => (
            <li key={address.email}>
              <span className="product-icon-tile" data-color="mint"><BadgeCheck size={19} aria-hidden="true" /></span>
              <div className="product-row-grow">
                <strong>{address.email}</strong>
                <small>{address.email === data.defaultEmail ? 'Primary email' : address.member ? 'Team member' : 'Verified'}</small>
              </div>
              {!address.member && <RemoveAddress address={address.email} onChange={changed} />}
            </li>
          ))}
          {data.pending.map(address => (
            <li key={address.email}>
              <span className="product-icon-tile" data-color="gold"><Clock size={19} aria-hidden="true" /></span>
              <div className="product-row-grow"><strong>{address.email}</strong><small>Verification pending</small></div>
              <div className="product-actions">
                <ProductButton styleType="secondary" aria-haspopup="dialog" onClick={() => setDialog({ email: address.email })}>Enter code</ProductButton>
                <RemoveAddress address={address.email} pending onChange={changed} />
              </div>
            </li>
          ))}
        </ul>
        {full && <div className="product-workspace-callout">
          <p>You’ve reached the linked-email limit on the {planName(session.workspace.plan)} plan.</p>
          <UpgradeFeatureButton feature="linked-emails" />
        </div>}
      </>
    )}
  </>;

  return <>
    {children({ capacity, add, list })}
    {dialog && <LinkAddressDialog pending={dialog.email} onChange={changed} onClose={() => setDialog(null)} />}
  </>;
}

export function LinkedEmailsPage({ session }) {
  const resource = useLinkedAddresses(session.workspace.role === 'owner' ? session.workspace.id : null);
  return <LinkedEmailManager session={session} resource={resource} onChange={resource.update}>
    {({ capacity, add, list }) => <>
      <ProductSectionHeader title="Linked emails" action={add}>
        Manage which addresses can receive form submissions in {session.workspace.name}.
      </ProductSectionHeader>
      <section className="product-panel">
        <div className="product-panel-heading">
          <div><h2>Recipient addresses</h2>{capacity}</div>
          <span className="product-icon-tile" data-color="lavender"><Mail size={21} aria-hidden="true" /></span>
        </div>
        {list}
      </section>
    </>}
  </LinkedEmailManager>;
}

export function LinkedEmailsDialog({ session, resource, onChange, onClose }) {
  return <LinkedEmailManager session={session} resource={resource} onChange={onChange}>
    {({ capacity, add, list }) => <WorkspaceDialog title="Manage linked emails" onClose={onClose}
      description="Verify an address to make it available as a recipient for this form.">
      {close => <>
        <div className="product-panel-heading">{capacity}{add}</div>
        {list}
        <div className="product-actions"><ProductButton styleType="secondary" onClick={close}>Done</ProductButton></div>
      </>}
    </WorkspaceDialog>}
  </LinkedEmailManager>;
}
