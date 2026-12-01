import { Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLoading, ProductNotice, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton } from './WorkspaceUserJot';
import './profile-security.css';

function isPasswordInputError(error) {
  return [400, 401, 422].includes(error?.status) || error?.message === 'The passwords do not match.';
}

function VerificationCode({ email, purpose, value, setValue, busy }) {
  const [challenge, setChallenge] = useState(null);
  const toast = useToast();
  const codeAction = useProductAction(toast.error);

  function sendCode() {
    void codeAction.run(async () => {
      const next = await productApi('/account/security/code', { method: 'POST', body: { purpose } });
      setValue('');
      setChallenge(next);
      toast.success('Verification code sent.');
    });
  }

  return (
    <div className="security-verification">
      <div>
        <p>Confirm with a six-digit code sent to <strong>{email}</strong>.</p>
        <ProductButton styleType="secondary" onClick={sendCode} disabled={busy || codeAction.busy}>
          {codeAction.busy ? 'Sending…' : challenge ? 'Send a new code' : 'Send code'}
        </ProductButton>
      </div>
      {challenge && (
        <>
          <label>Verification code
            <input type="text" name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={value} onChange={event => setValue(event.target.value)} />
          </label>
          {challenge.devCode && <p className="product-inline-note">Local development code <strong>{challenge.devCode}</strong></p>}
        </>
      )}
    </div>
  );
}

function PasswordSettings({ email, state, onSaved, action }) {
  const productDate = useProductDate();
  const [useEmailCode, setUseEmailCode] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [code, setCode] = useState('');
  const toast = useToast();
  const emailRequired = useEmailCode || !state.hasPassword;

  function save(event) {
    event.preventDefault();
    void action.run(async () => {
      if (newPassword !== confirmation) throw new Error('The passwords do not match.');
      const body = { newPassword, ...(emailRequired ? { code } : { currentPassword }) };
      const next = await productApi('/account/security', { method: 'PATCH', body });
      onSaved(next);
      setUseEmailCode(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmation('');
      setCode('');
      toast.success('Password saved. Other sessions have been signed out.');
    });
  }

  return (
    <form className="product-fields" onSubmit={save}>
      {state.passwordChangedAt && <p className="product-field-hint">Last updated {productDate(state.passwordChangedAt)}</p>}
      {emailRequired ? (
        <VerificationCode email={email} purpose="password" value={code} setValue={setCode} busy={action.busy} />
      ) : (
        <label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={128} value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></label>
      )}
      <label>New password
        <input type="password" name="newPassword" autoComplete="new-password" required minLength={8} maxLength={128} value={newPassword} onChange={event => setNewPassword(event.target.value)} />
        <span className="product-field-hint">Use 8 or more characters with uppercase and lowercase letters and a number.</span>
      </label>
      <label>Confirm new password<input type="password" name="confirmPassword" autoComplete="new-password" required minLength={8} maxLength={128} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
      {isPasswordInputError(action.error) && <ProductNotice error={action.error} />}
      <div className="product-actions">
        <ProductButton type="submit" disabled={action.busy || (emailRequired && code.length !== 6)}>
          {action.busy ? 'Saving…' : state.hasPassword ? 'Change password' : 'Add password'}
        </ProductButton>
        {state.hasPassword && (
          <ProductButton styleType="text" disabled={action.busy} onClick={() => {
            setUseEmailCode(value => !value);
            setCode('');
            setCurrentPassword('');
            action.clearError();
          }}>{useEmailCode ? 'Use my current password' : 'Use an email code'}</ProductButton>
        )}
      </div>
    </form>
  );
}

function DeleteAccountDialog({ user, onClose, onSession }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState('');
  const codeInput = useRef(null);
  const request = useProductAction(toast.error);
  const confirmation = useProductAction(error => {
    if (![400, 401, 422].includes(error.status)) toast.error(error);
  });
  const { data, loading, error, reload } = useProductResource('/account/security', user.id);
  const deletion = data?.deletion;
  const { email } = user;
  const busy = request.busy || confirmation.busy;

  useEffect(() => {
    if (challenge && !request.busy) codeInput.current?.focus();
  }, [challenge, request.busy]);

  function sendCode() {
    if (busy) return;
    confirmation.clearError();
    void request.run(async () => {
      const result = await productApi('/account/security/code', { method: 'POST', body: { purpose: 'delete' } });
      setCode('');
      setChallenge(result);
      toast.success('Verification code sent.');
    });
  }

  function submit(event) {
    event.preventDefault();
    if (!challenge) return sendCode();
    if (busy || code.length !== 6) return;
    void confirmation.run(async () => {
      await productApi('/account/security', { method: 'DELETE', body: { email, code } });
      navigate('/app/login?account=deletion-scheduled', { replace: true });
      onSession(null);
    });
  }

  return (
    <WorkspaceDialog danger title={challenge ? 'Confirm account deletion' : 'Delete your account?'}
      description={deletion && !deletion.blockedReason ? (challenge ? 'Enter the six-digit verification code.' : 'Verify your sign-in email before deleting your account.') : undefined}
      onClose={onClose} busy={busy}>
      {close => {
        if (loading) return <ProductLoading label="Checking account deletion…" />;
        if (error) return <>
          <ProductNotice error={error} />
          <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>
        </>;
        if (!deletion) return null;
        if (deletion.blockedReason) return <>
          <p>{deletion.blockedReason}</p>
          <UserJotButton styleType="text" target={{ to: 'messages', compose: { text: 'I need help with account deletion.' } }}>Contact support</UserJotButton>
        </>;
        return <form className="product-fields" onSubmit={submit}>
          <div className="account-deletion-email">
            <span className="product-icon-tile"><Mail size={18} aria-hidden="true" /></span>
            <div><span>{challenge ? 'Verification email' : 'Send a code to'}</span><strong>{email}</strong></div>
          </div>
          {challenge && <div className="account-deletion-code">
            <label>Verification code
              <input ref={codeInput} type="text" name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}"
                placeholder="000000" required disabled={busy} value={code} aria-invalid={confirmation.error?.status === 401 || undefined}
                onChange={event => { setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6)); confirmation.clearError(); }} />
            </label>
            <ProductButton styleType="text" disabled={busy} onClick={sendCode}>{request.busy ? 'Sending…' : 'Send a new code'}</ProductButton>
            {challenge.devCode && <p className="product-field-hint">Local development code <strong>{challenge.devCode}</strong></p>}
          </div>}
          <div className="account-deletion-impact">
            <strong>What happens next</strong>
            <p>Confirmation signs you out immediately. Permanent deletion begins after {deletion.waitDays} days.</p>
            {deletion.workspacesToDelete > 0 && <p>Any workspace you solely own will be deleted along with its forms, submissions, and files.</p>}
          </div>
          {[400, 401, 422].includes(confirmation.error?.status) && <ProductNotice error={confirmation.error} />}
          <div className="product-actions account-deletion-actions">
            <ProductButton styleType="secondary" disabled={busy} onClick={close}>Cancel</ProductButton>
            {challenge ? (
              <ProductButton type="submit" styleType="danger" disabled={busy || code.length !== 6}>
                {confirmation.busy ? 'Verifying…' : 'Confirm deletion'}
              </ProductButton>
            ) : <ProductButton type="submit" disabled={busy}>{request.busy ? 'Sending…' : 'Send verification code'}</ProductButton>}
          </div>
        </form>;
      }}
    </WorkspaceDialog>
  );
}

export function ProfileDeleteAccount({ user, disabled, onSession }) {
  const [open, setOpen] = useState(false);

  return <>
    <ProductButton styleType="text" className="product-profile-delete" aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
      Delete account
    </ProductButton>
    {open && <DeleteAccountDialog user={user} onClose={() => setOpen(false)} onSession={onSession} />}
  </>;
}

export function ProfilePasswordDialog({ user, onClose }) {
  const { data, loading, error, reload } = useProductResource('/account/security', user.id);
  const [savedPassword, setSavedPassword] = useState(null);
  const toast = useToast();
  const action = useProductAction(error => {
    if (!isPasswordInputError(error)) toast.error(error);
  });
  const state = data && { ...data, ...savedPassword };

  return (
    <WorkspaceDialog title="Manage password" onClose={onClose} busy={action.busy}>
      {() => <>
        {loading && <ProductLoading label="Loading password settings…" />}
        {error && <><ProductNotice error={error} /><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></>}
        {state && (state.passwordLoginEnabled === false
          ? <p>This account signs in with Google.</p>
          : <PasswordSettings email={user.email} state={state} onSaved={setSavedPassword} action={action} />)}
      </>}
    </WorkspaceDialog>
  );
}
