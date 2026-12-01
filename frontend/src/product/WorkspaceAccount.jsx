import { Camera, ChevronDown, Mail, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductIconButton, ProductNotice, ProductSectionHeader, profileInitials, useProductDate } from './components';
import ProfileTimeZone, { timeZoneLabel } from './ProfileTimeZone';
import { ProfileDeleteAccount, ProfilePasswordDialog } from './ProfileSecurity';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import './workspace-settings.css';

const photoLimit = 10 * 1024 * 1024;

function ChangeEmail({ currentEmail, onChanged, onClose }) {
  const [challenge, setChallenge] = useState(null);
  const codeInput = useRef(null);
  const toast = useToast();
  const action = useProductAction(error => {
    if (![400, 401, 409, 422].includes(error.status)) toast.error(error);
  });
  const target = challenge?.email;

  useEffect(() => { if (target) codeInput.current?.focus(); }, [target]);

  function request(email) {
    void action.run(async () => {
      const { devCurrentCode, devNewCode } = await productApi('/me/email/request', { method: 'POST', body: { email } });
      setChallenge({ email, devCurrentCode, devNewCode });
      toast.success('Verification codes sent.');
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
          {[400, 401, 409, 422].includes(action.error?.status) && <ProductNotice error={action.error} />}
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

function ProfilePhoto({ user, busy, onUpload, onRemove }) {
  const upload = useRef(null);
  const container = useRef(null);
  const trigger = useRef(null);
  const controls = useId();
  const [menuMode, setMenuMode] = useState(null);
  const hasPhoto = Boolean(user.avatarUrl);
  const open = hasPhoto && Boolean(menuMode);

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event) {
      if (!container.current?.contains(event.target)) setMenuMode(null);
    }
    function dismissOnEscape(event) {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      setMenuMode(null);
      if (container.current?.contains(document.activeElement)) trigger.current?.focus();
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [open]);

  function pickPhoto() {
    setMenuMode(null);
    trigger.current?.focus({ preventScroll: true });
    upload.current?.click();
  }

  return (
    <div className="product-profile-photo" ref={container}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse' && hasPhoto && !busy) setMenuMode(mode => mode ?? 'hover');
      }}
      onPointerLeave={event => {
        const focused = document.activeElement;
        if (focused === trigger.current || !event.currentTarget.contains(focused)) setMenuMode(mode => mode === 'hover' ? null : mode);
      }}
      onBlur={event => {
        const next = event.relatedTarget;
        if (next instanceof Node && !event.currentTarget.contains(next) && !next.contains(event.currentTarget)) setMenuMode(null);
      }}>
      <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) onUpload(file);
      }} />
      <button type="button" ref={trigger} className="product-profile-avatar-trigger" aria-disabled={busy}
        aria-label={hasPhoto ? 'Profile photo options' : 'Upload photo'} aria-expanded={hasPhoto ? open : undefined}
        aria-controls={hasPhoto ? controls : undefined} title={hasPhoto ? undefined : 'Upload photo (JPG, PNG, or WebP up to 10 MB)'}
        onClick={() => {
          if (busy) return;
          if (hasPhoto) setMenuMode(mode => mode === 'click' ? null : 'click');
          else pickPhoto();
        }}>
        <span className="product-profile-avatar" aria-hidden="true">{hasPhoto ? <img src={user.avatarUrl} alt="" /> : profileInitials(user)}</span>
        <span className="product-profile-photo-badge"><Camera size={13} aria-hidden="true" /></span>
      </button>
      {hasPhoto && <div className="product-profile-photo-menu" id={controls} hidden={!open}>
        <div role="group" aria-label="Profile photo actions">
          <button type="button" className="product-nav-link" title="JPG, PNG, or WebP up to 10 MB" disabled={busy} onClick={pickPhoto}>
            <Camera size={16} aria-hidden="true" />Change photo
          </button>
          <button type="button" className="product-nav-link product-profile-photo-remove" disabled={busy} onClick={() => {
            setMenuMode(null);
            trigger.current?.focus({ preventScroll: true });
            onRemove();
          }}><Trash2 size={16} aria-hidden="true" />Remove photo</button>
        </div>
      </div>}
    </div>
  );
}

export function ProfilePage({ session, onSession }) {
  const { user } = session;
  const profileForm = useId();
  const [name, setName] = useState(user.name ?? '');
  const [timezone, setTimezone] = useState(user.timezone ?? '');
  const [choosingTimezone, setChoosingTimezone] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [managingPassword, setManagingPassword] = useState(false);
  const toast = useToast();
  const action = useProductAction(toast.error);
  const preferencesAction = useProductAction(toast.error);
  const busy = action.busy || preferencesAction.busy;
  const productDate = useProductDate();
  const timezoneLabel = timeZoneLabel(timezone);
  const changed = name.trim() !== (user.name ?? '') || timezone !== (user.timezone ?? '');
  const passwordSignIn = session.capabilities.passwordSignIn ?? session.capabilities.changeSignInEmail;

  function updatePhoto(file) {
    if (busy) return;
    void action.run(async () => {
      if (!file) {
        onSession(await productApi('/me/photo', { method: 'DELETE' }));
        toast.success('Profile photo removed.');
        return;
      }
      if (file.size > photoLimit) throw new Error('Choose an image no larger than 10 MB.');
      const body = new FormData();
      body.set('image', file);
      onSession(await productApi('/me/photo', { method: 'PUT', body }));
      toast.success('Profile photo updated.');
    });
  }

  function save(event) {
    event.preventDefault();
    if (busy || !changed) return;
    void action.run(async () => {
      const next = await productApi('/me', { method: 'PATCH', body: { name, timezone } });
      onSession(next);
      setName(next.user.name);
      setTimezone(next.user.timezone ?? '');
      toast.success('Profile updated.');
    });
  }

  return (
    <>
      <ProductSectionHeader title="My account">Manage the profile you use to access Forms for Web.</ProductSectionHeader>
      <div className="product-account-layout">
        <section className="product-panel product-account-profile">
          <div className="product-profile-heading">
            <ProfilePhoto user={user} busy={busy} onUpload={updatePhoto} onRemove={() => updatePhoto()} />
            <div>
              <h2>Profile details</h2>
              {user.createdAt && <p>Member since {productDate(user.createdAt)}</p>}
            </div>
          </div>
          <form id={profileForm} className="product-fields" onSubmit={save}>
            <label>Name<input name="name" maxLength={100} autoComplete="name" value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
            <div className="product-profile-email">
              <label>Sign-in email<input type="email" autoComplete="email" value={user.email} readOnly /></label>
              {session.capabilities.changeSignInEmail !== false && <ProductIconButton icon={Pencil} label="Change sign-in email" aria-haspopup="dialog" disabled={busy} onClick={() => setChangingEmail(true)} />}
              {passwordSignIn && <ProductButton styleType="text" aria-haspopup="dialog" disabled={busy} onClick={() => setManagingPassword(true)}>Manage password</ProductButton>}
            </div>
            <div className="profile-timezone">
              <span>Time zone</span>
              <ProductButton styleType="secondary" aria-label={`Time zone, ${timezoneLabel}`} aria-haspopup="dialog" disabled={busy}
                onClick={() => setChoosingTimezone(true)}>{timezoneLabel}<ChevronDown size={17} aria-hidden="true" /></ProductButton>
            </div>
          </form>
          <div className="product-actions product-profile-actions">
            <ProductButton type="submit" form={profileForm} disabled={busy || !changed}>Save profile</ProductButton>
            <ProfileDeleteAccount user={user} disabled={busy} onSession={onSession} />
          </div>
        </section>
        <EmailNotifications session={session} onSession={onSession} action={preferencesAction} busy={busy} />
      </div>
      {choosingTimezone && <ProfileTimeZone current={timezone} onChoose={setTimezone} onClose={() => setChoosingTimezone(false)} />}
      {changingEmail && <ChangeEmail currentEmail={user.email} onClose={() => setChangingEmail(false)} onChanged={next => { onSession(next); toast.success('Sign-in email updated.'); }} />}
      {managingPassword && <ProfilePasswordDialog user={user} onClose={() => setManagingPassword(false)} />}
    </>
  );
}

function EmailNotifications({ session, onSession, action, busy }) {
  const { hash } = useLocation();
  const card = useRef(null);
  const [draft, setDraft] = useState(null);
  const toast = useToast();
  const saved = Boolean(session.user.monthlyEmail);
  const monthlyEmail = draft ?? saved;

  useEffect(() => {
    if (hash !== '#notifications' && hash !== '#preferences') return;
    const frame = window.requestAnimationFrame(() => {
      card.current?.scrollIntoView({ block: 'nearest' });
      card.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash]);

  function save(event) {
    event.preventDefault();
    if (monthlyEmail === saved || busy) return;
    void action.run(async () => {
      onSession(await productApi('/me', { method: 'PATCH', body: { monthlyEmail } }));
      setDraft(null);
      toast.success('Email preferences updated.');
    });
  }

  return (
    <section className="product-panel" id="notifications" ref={card} tabIndex={-1} aria-labelledby="account-notifications-title">
      <div className="product-panel-heading">
        <h2 id="account-notifications-title">Email notifications</h2><span className="product-icon-tile" data-color="lavender"><Mail size={21} aria-hidden="true" /></span>
      </div>
      <form onSubmit={save}>
        <div className="product-preference-list">
          <label>
            <span><strong>Monthly usage report</strong><small>Receive a summary of submissions for workspaces you own.</small></span>
            <input type="checkbox" role="switch" checked={monthlyEmail} onChange={event => {
              setDraft(event.target.checked);
            }} disabled={busy} />
          </label>
          <label>
            <span><strong>Submission limit alerts</strong><small>Workspace owners receive alerts when usage reaches 90% and 100% of the monthly limit.</small></span>
            <input type="checkbox" role="switch" checked disabled />
          </label>
        </div>
        <div className="product-actions"><ProductButton type="submit" disabled={busy || monthlyEmail === saved}>{action.busy ? 'Saving…' : 'Save preferences'}</ProductButton></div>
      </form>
      {!session.capabilities?.email && <p className="product-inline-note">This deployment has no email delivery configured.</p>}
    </section>
  );
}
