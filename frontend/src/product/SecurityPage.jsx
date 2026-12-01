import { KeyRound, Shield, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton } from './WorkspaceUserJot';
import './security-page.css';

function VerificationCode({ email, purpose, value, setValue, busy }) {
  const [challenge, setChallenge] = useState(null);
  const codeAction = useProductAction();

  function sendCode() {
    void codeAction.run(async () => {
      const next = await productApi('/account/security/code', { method: 'POST', body: { purpose } });
      setValue('');
      setChallenge(next);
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
      <ProductNotice error={codeAction.error} />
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

function PasswordSettings({ email, state, onSaved }) {
  const productDate = useProductDate();
  const [useEmailCode, setUseEmailCode] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const action = useProductAction();
  const emailRequired = useEmailCode || !state.hasPassword;

  function save(event) {
    event.preventDefault();
    setNotice('');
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
      setNotice('Password saved. Other sessions have been signed out.');
    });
  }

  return (
    <section className="product-panel security-section" aria-labelledby="security-password-title">
      <div className="security-section-heading">
        <span className="product-icon-tile" data-color="lavender"><KeyRound size={20} aria-hidden="true" /></span>
        <div>
          <h2 id="security-password-title">{state.hasPassword ? 'Change password' : 'Add a password'}</h2>
          <p>Use a password or an email code to sign in to Forms4Web.</p>
          {state.passwordChangedAt && <p className="security-password-date">Last updated {productDate(state.passwordChangedAt)}</p>}
        </div>
      </div>
      <ProductNotice error={action.error}>{notice}</ProductNotice>
      <form className="product-fields security-form" onSubmit={save}>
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
        <div className="product-actions">
          <ProductButton type="submit" disabled={action.busy || (emailRequired && code.length !== 6)}>
            {action.busy ? 'Saving…' : state.hasPassword ? 'Change password' : 'Add password'}
          </ProductButton>
          {state.hasPassword && (
            <ProductButton styleType="text" disabled={action.busy} onClick={() => {
              setUseEmailCode(value => !value);
              setCode('');
              setCurrentPassword('');
              setNotice('');
              action.clearError();
            }}>{useEmailCode ? 'Use my current password' : 'Use an email code'}</ProductButton>
          )}
        </div>
      </form>
    </section>
  );
}

function DeleteAccountDialog({ email, deletion, onClose, onSession }) {
  const navigate = useNavigate();
  const [confirmation, setConfirmation] = useState('');
  const [code, setCode] = useState('');
  const action = useProductAction();

  function schedule(event) {
    event.preventDefault();
    void action.run(async () => {
      await productApi('/account/security', { method: 'DELETE', body: { email: confirmation, code } });
      navigate('/app/login?account=deletion-scheduled', { replace: true });
      onSession(null);
    });
  }

  return (
    <WorkspaceDialog title="Delete your account?" description={`You will be signed out immediately. Permanent deletion starts after ${deletion.waitDays} days.`} onClose={onClose} busy={action.busy}>
      {close => (
        <form className="product-fields security-form" onSubmit={schedule}>
          {deletion.workspacesToDelete > 0 && (
            <p>{deletion.workspacesToDelete === 1 ? 'The workspace you solely own and its forms and submissions will be removed.' : 'Workspaces you solely own and their forms and submissions will be removed.'}</p>
          )}
          <label>Type your account email to confirm
            <input type="email" name="email" autoComplete="off" spellCheck={false} required maxLength={254} value={confirmation} onChange={event => setConfirmation(event.target.value)} data-initial-focus />
          </label>
          <VerificationCode email={email} purpose="delete" value={code} setValue={setCode} busy={action.busy} />
          <ProductNotice error={action.error} />
          <div className="product-actions">
            <ProductButton styleType="secondary" disabled={action.busy} onClick={close}>Cancel</ProductButton>
            <ProductButton type="submit" styleType="danger" disabled={action.busy || code.length !== 6 || confirmation.trim().toLowerCase() !== email.toLowerCase()}>
              {action.busy ? 'Scheduling…' : 'Schedule deletion'}
            </ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}

export default function SecurityPage({ session, onSession }) {
  const { data, loading, error, reload } = useProductResource('/account/security', session.user.id);
  const [savedPassword, setSavedPassword] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const state = data && { ...data, ...savedPassword };

  return (
    <>
      <ProductSectionHeader title="Security">Manage your account access.</ProductSectionHeader>
      {loading && <ProductLoading label="Loading security settings…" />}
      {error && <section className="product-panel"><ProductNotice error={error} /><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></section>}
      {state && (
        <>
          {state.passwordLoginEnabled !== false && <PasswordSettings email={session.user.email} state={state} onSaved={setSavedPassword} />}
          <section className="product-panel security-section security-danger" aria-labelledby="security-deletion-title">
            <div className="security-section-heading">
              <span className="product-icon-tile"><Shield size={20} aria-hidden="true" /></span>
              <div>
                <h2 id="security-deletion-title">Delete account</h2>
                <p>Scheduling deletion signs you out and disables sign-in. Your account and workspaces you solely own are permanently removed after {state.deletion.waitDays} days.</p>
              </div>
            </div>
            {state.deletion.blockedReason ? (
              <div className="product-inline-note">
                <p>{state.deletion.blockedReason}</p>
                <UserJotButton styleType="text" target={{ to: 'messages', compose: { text: 'I need help with account deletion.' } }}>Contact support</UserJotButton>
              </div>
            ) : (
              <div className="product-actions">
                <ProductButton styleType="danger" onClick={() => setDeleteOpen(true)}><Trash2 size={17} aria-hidden="true" /> Delete account</ProductButton>
              </div>
            )}
          </section>
          {deleteOpen && (
            <DeleteAccountDialog email={session.user.email} deletion={state.deletion} onClose={() => setDeleteOpen(false)} onSession={onSession} />
          )}
        </>
      )}
    </>
  );
}
