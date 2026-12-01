import { ChevronDown, Mail, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import ProfileTimeZone, { timeZoneLabel } from './ProfileTimeZone';
import WorkspaceDialog from './WorkspaceDialog';
import './workspace-settings.css';

const photoLimit = 10 * 1024 * 1024;
const accountTabs = [
  ['Profile', '/app/account/profile'],
  ['Team', '/app/account/team'],
  ['Linked emails', '/app/account/emails'],
  ['Billing & usage', '/app/billing'],
  ['API keys', '/app/api-keys', true],
  ['Preferences', '/app/account/preferences'],
  ['Security', '/app/account/security'],
];

export function WorkspaceAccountNavigation({ session, children }) {
  return (
    <>
      <nav className="product-tabs product-account-tabs" aria-label="Account settings">
        {accountTabs.filter(([, , ownerOnly]) => !ownerOnly || session.workspace.role === 'owner').map(([label, to]) => (
          <NavLink key={to} to={to} className="product-tab" end>{label}</NavLink>
        ))}
      </nav>
      {children}
    </>
  );
}

function ChangeEmail({ currentEmail, onChanged, onClose }) {
  const [challenge, setChallenge] = useState(null);
  const codeInput = useRef(null);
  const action = useProductAction();
  const target = challenge?.email;

  useEffect(() => { if (target) codeInput.current?.focus(); }, [target]);

  function request(email) {
    void action.run(async () => {
      const { devCurrentCode, devNewCode } = await productApi('/me/email/request', { method: 'POST', body: { email } });
      setChallenge({ email, devCurrentCode, devNewCode });
    });
  }

  function save(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (!challenge) {
      request(String(fields.get('email')).trim().toLowerCase());
      return;
    }
    void action.run(async () => {
      const next = await productApi('/me/email/verify', { method: 'POST', body: {
        email: challenge.email, currentCode: fields.get('currentCode'), newCode: fields.get('newCode'),
      } });
      onChanged(next);
      onClose();
    });
  }

  return (
    <WorkspaceDialog title="Change sign-in email" description={challenge
      ? 'Enter the verification code from each inbox to finish the change.'
      : 'You’ll need access to both addresses to verify the change.'} busy={action.busy} onClose={onClose}>
      {close => (
        <form className="product-fields" onSubmit={save}>
          {challenge ? (
            <>
              <label>Code sent to {currentEmail}<input ref={codeInput} name="currentCode" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></label>
              <label>Code sent to {challenge.email}<input name="newCode" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></label>
              {challenge.devCurrentCode && <p className="product-dev-code">Local codes <strong>{challenge.devCurrentCode}</strong> current · <strong>{challenge.devNewCode}</strong> new</p>}
            </>
          ) : <label>New email address<input type="email" name="email" required maxLength={254} placeholder="name@example.com" data-initial-focus /></label>}
          <ProductNotice error={action.error} />
          <div className="product-actions">
            {challenge && <ProductButton className="product-workspace-resend" styleType="text" disabled={action.busy} onClick={() => request(challenge.email)}>Resend codes</ProductButton>}
            <ProductButton styleType="secondary" disabled={action.busy} onClick={close}>Cancel</ProductButton>
            <ProductButton type="submit" disabled={action.busy}>{challenge ? 'Verify and save' : 'Send codes'}</ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}

function ProfilePhoto({ user, onSession }) {
  const upload = useRef(null);
  const action = useProductAction();
  const [notice, setNotice] = useState('');

  function uploadPhoto(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setNotice('');
    void action.run(async () => {
      if (file.size > photoLimit) throw new Error('Choose an image no larger than 10 MB.');
      const body = new FormData();
      body.set('image', file);
      onSession(await productApi('/me/photo', { method: 'PUT', body }));
      setNotice('Profile photo updated.');
    });
  }

  function removePhoto() {
    setNotice('');
    void action.run(async () => {
      onSession(await productApi('/me/photo', { method: 'DELETE' }));
      setNotice('Profile photo removed.');
    });
  }

  return (
    <section className="product-panel">
      <div className="product-profile-photo">
        <span aria-hidden="true">{user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <UserRound size={29} />}</span>
        <div><h2>Profile photo</h2><p>JPG, PNG, or WebP up to 10 MB.</p></div>
        <div className="product-actions">
          <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadPhoto} />
          <ProductButton styleType="secondary" onClick={() => upload.current?.click()} disabled={action.busy}>{user.avatarUrl ? 'Change photo' : 'Upload photo'}</ProductButton>
          {user.avatarUrl && <ProductButton styleType="text" onClick={removePhoto} disabled={action.busy}>Remove photo</ProductButton>}
        </div>
      </div>
      <ProductNotice error={action.error}>{notice}</ProductNotice>
    </section>
  );
}

export function ProfilePage({ session, onSession }) {
  const { user } = session;
  const [name, setName] = useState(user.name ?? '');
  const [timezone, setTimezone] = useState(user.timezone ?? '');
  const [choosingTimezone, setChoosingTimezone] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [notice, setNotice] = useState('');
  const action = useProductAction();
  const productDate = useProductDate();
  const timezoneLabel = timeZoneLabel(timezone);

  function save(event) {
    event.preventDefault();
    setNotice('');
    void action.run(async () => {
      const next = await productApi('/me', { method: 'PATCH', body: { name, timezone } });
      onSession(next);
      setName(next.user.name);
      setTimezone(next.user.timezone ?? '');
      setNotice('Profile updated.');
    });
  }

  return (
    <>
      <ProductSectionHeader title="My account">Manage the profile you use to access Forms for Web.</ProductSectionHeader>
      <ProfilePhoto user={user} onSession={onSession} />
      <section className="product-panel product-account-profile">
        <div className="product-panel-heading">
          <div><h2>Profile details</h2><p>Choose how your name and dates appear in the app.</p></div>
          <span className="product-icon-tile" data-color="lavender"><UserRound size={21} aria-hidden="true" /></span>
        </div>
        <form className="product-fields" onSubmit={save}>
          <label>Name<input name="name" maxLength={100} autoComplete="name" value={name} onChange={event => setName(event.target.value)} /></label>
          <div className="product-profile-email">
            <label>Sign-in email<input type="email" autoComplete="email" value={user.email} readOnly /></label>
            {session.capabilities.changeSignInEmail !== false && <ProductButton styleType="secondary" aria-haspopup="dialog" onClick={() => setChangingEmail(true)}>Change email</ProductButton>}
          </div>
          <div className="profile-timezone">
            <span>Time zone</span>
            <ProductButton styleType="secondary" aria-label={`Time zone, ${timezoneLabel}`} aria-haspopup="dialog" disabled={action.busy}
              onClick={() => setChoosingTimezone(true)}>{timezoneLabel}<ChevronDown size={17} aria-hidden="true" /></ProductButton>
          </div>
          {user.createdAt && <p className="product-field-hint">Member since {productDate(user.createdAt)}</p>}
          <ProductNotice error={action.error}>{notice}</ProductNotice>
          <div className="product-actions"><ProductButton type="submit" disabled={action.busy || (name.trim() === (user.name ?? '') && timezone === (user.timezone ?? ''))}>{action.busy ? 'Saving…' : 'Save profile'}</ProductButton></div>
        </form>
      </section>
      {choosingTimezone && <ProfileTimeZone current={timezone} onChoose={setTimezone} onClose={() => setChoosingTimezone(false)} />}
      {changingEmail && <ChangeEmail currentEmail={user.email} onClose={() => setChangingEmail(false)} onChanged={next => { onSession(next); setNotice('Sign-in email updated.'); }} />}
    </>
  );
}

export function PreferencesPage({ session, onSession }) {
  const [draft, setDraft] = useState(null);
  const [notice, setNotice] = useState('');
  const action = useProductAction();
  const saved = Boolean(session.user.monthlyEmail);
  const monthlyEmail = draft ?? saved;

  function save(event) {
    event.preventDefault();
    if (monthlyEmail === saved || action.busy) return;
    setNotice('');
    void action.run(async () => {
      onSession(await productApi('/me', { method: 'PATCH', body: { monthlyEmail } }));
      setDraft(null);
      setNotice('Email preferences updated.');
    });
  }

  return (
    <>
      <ProductSectionHeader title="Preferences">Choose the email updates you receive about your workspaces.</ProductSectionHeader>
      <section className="product-panel">
        <div className="product-panel-heading">
          <h2>Email notifications</h2><span className="product-icon-tile" data-color="lavender"><Mail size={21} aria-hidden="true" /></span>
        </div>
        <form onSubmit={save}>
          <div className="product-preference-list">
            <label>
              <span><strong>Monthly usage report</strong><small>Receive a summary of submissions for workspaces you own.</small></span>
              <input type="checkbox" role="switch" checked={monthlyEmail} onChange={event => {
                setDraft(event.target.checked);
                setNotice('');
                action.clearError();
              }} disabled={action.busy} />
            </label>
            <label>
              <span><strong>Submission limit alerts</strong><small>Workspace owners receive alerts when usage reaches 90% and 100% of the monthly limit.</small></span>
              <input type="checkbox" role="switch" checked disabled />
            </label>
          </div>
          <div className="product-actions"><ProductButton type="submit" disabled={action.busy || monthlyEmail === saved}>{action.busy ? 'Saving…' : 'Save preferences'}</ProductButton></div>
        </form>
        {!session.capabilities?.email && <p className="product-inline-note">This deployment has no email delivery configured.</p>}
        <ProductNotice error={action.error}>{notice}</ProductNotice>
      </section>
    </>
  );
}
