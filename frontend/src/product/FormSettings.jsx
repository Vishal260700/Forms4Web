import { ChevronDown, Globe, Reply, Settings2, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLoading, ProductNotice } from './components';
import FormNotifications from './FormNotifications';
import { captchaWidgets } from './form-installation';
import NotificationPreview, { FieldTemplateInput } from './NotificationPreview';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './form-delivery.css';

const sections = [
  ['details', 'Form details'],
  ['email', 'Email configuration'],
  ['security', 'Security settings'],
  ['autoresponder', 'Automatic replies'],
  ['advanced', 'Advanced options'],
];

const retentionPresets = new Map([
  [7, '7 days'],
  [30, '30 days'],
  [90, '3 months'],
  [365, '1 year'],
  [1095, '3 years'],
]);

function submissionQuantity(count) {
  return `${count.toLocaleString()} ${count === 1 ? 'submission' : 'submissions'}`;
}

function useFormSettings(form, onSaved, message) {
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);

  function save(body) {
    return run(async () => {
      const { form: updated } = await productApi(`/forms/${encodeURIComponent(form.id)}`, { method: 'PATCH', body });
      onSaved(updated);
      toast.success(message);
    });
  }

  return { busy, save };
}

function SettingsSection({ section, icon: Icon, color, children }) {
  const [, title] = sections.find(([id]) => id === section);
  return <section className="product-panel form-settings-panel" id={`form-settings-${section}`} aria-labelledby={`form-settings-heading-${section}`}>
    <header className="form-settings-heading">
      <span className="form-feature-icon" data-color={color}><Icon size={21} aria-hidden="true" /></span>
      <h2 id={`form-settings-heading-${section}`} tabIndex={-1}>{title}</h2>
    </header>
    {children}
  </section>;
}

function SettingsNavigation({ location, current, label }) {
  const picker = useRef(null);
  const summary = useRef(null);
  const { hash, key, search } = location;

  useEffect(() => {
    picker.current.open = false;
    if (hash !== `#form-settings-${current}`) return;
    // Wait until the workspace shell has handled focus for this navigation.
    const frame = requestAnimationFrame(() => {
      const section = document.getElementById(`form-settings-${current}`);
      section?.querySelector('h2')?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [current, hash, key]);

  const links = <ul>{sections.map(([id, title]) => <li key={id}>
    <Link to={{ search, hash: `#form-settings-${id}` }} aria-current={id === current ? 'location' : undefined}>{title}</Link>
  </li>)}</ul>;

  return <nav className="product-panel form-settings-sidebar" aria-label="Settings sections">
    <div className="form-settings-section-list">{links}</div>
    <details className="form-settings-picker" ref={picker} onToggle={event => {
      if (!event.currentTarget.open) return;
      const menu = event.currentTarget.querySelector('ul');
      if (menu.getBoundingClientRect().bottom > document.documentElement.clientHeight) {
        summary.current.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !picker.current.open) return;
      event.preventDefault();
      picker.current.open = false;
      summary.current.focus();
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}>
      <summary ref={summary}><Settings2 size={17} aria-hidden="true" /><span>{label}</span><ChevronDown size={17} aria-hidden="true" /></summary>
      {links}
    </details>
  </nav>;
}

function FormDetails({ form, onForm }) {
  const { busy, save } = useFormSettings(form, onForm, 'Form details saved.');
  return <SettingsSection section="details" icon={Globe} color="lilac">
    <form className="product-fields" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void save({ name: data.get('name'), websiteUrl: data.get('websiteUrl') });
    }}>
      <label>Form name<input name="name" required maxLength={100} defaultValue={form.name} /></label>
      <label>Website URL<input name="websiteUrl" inputMode="url" autoCapitalize="none" spellCheck={false} maxLength={2000} defaultValue={form.websiteUrl ?? ''} placeholder="example.com or localhost" />
        <span className="product-field-hint">Set the allowed origins in Security settings if you want to restrict where this form can receive submissions.</span>
      </label>
      <div className="product-actions"><ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save form details'}</ProductButton></div>
    </form>
  </SettingsSection>;
}

function FormSecurity({ form, session, onForm }) {
  const managedChoice = 'managed-hcaptcha';
  const currentChoice = form.captchaManaged ? managedChoice : form.captchaProvider || 'none';
  const [selectedCaptchaChoice, setCaptchaChoice] = useState(currentChoice);
  const [siteKey, setSiteKey] = useState(form.captchaManaged ? '' : form.captchaSiteKey || '');
  const [secret, setSecret] = useState('');
  const [filter, setFilter] = useState(form.advancedSpamFilter !== false);
  const { captchaProviders = [], managedHcaptcha, webhooks } = session.capabilities || {};
  const managedAvailable = form.managedHcaptchaAvailable ?? managedHcaptcha;
  const showManaged = managedAvailable || form.captchaManaged;
  const captchaChoice = !showManaged && selectedCaptchaChoice === managedChoice ? currentChoice : selectedCaptchaChoice;
  const captchaManaged = captchaChoice === managedChoice;
  const captcha = captchaManaged ? 'hcaptcha' : captchaChoice;
  const showKeys = !captchaManaged && captchaProviders.includes(captcha);
  const showLegacyRecaptcha = captcha === 'recaptcha-v3' && (showKeys || form.allowLegacyRecaptchaV3);
  const legacyCaptcha = Boolean(captchaWidgets[form.captchaProvider]) && !captchaProviders.includes(form.captchaProvider);
  const canEditDomains = webhooks || form.domains?.length > 0;
  const { busy, save } = useFormSettings(form, updated => {
    onForm(updated);
    setSiteKey(updated.captchaManaged ? '' : updated.captchaSiteKey || '');
    setSecret('');
  }, 'Security settings saved.');

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const domains = data.get('domains');
    const protection = data.get('spamProtectionLevel');
    void save({
      captchaProvider: captcha, captchaManaged,
      ...(showKeys ? { captchaSiteKey: siteKey.trim(), ...(secret ? { captchaSecret: secret } : {}) } : {}),
      ...(showLegacyRecaptcha ? { allowLegacyRecaptchaV3: data.has('allowLegacyRecaptchaV3') } : {}),
      advancedSpamFilter: filter,
      ...(protection ? { spamProtectionLevel: protection } : {}),
      ...(domains !== null ? { domains: domains.split(/[\n,]/).map(value => value.trim()).filter(Boolean) } : {}),
    });
  }

  return <SettingsSection section="security" icon={ShieldCheck} color="mint">
    <form className="product-fields" onSubmit={submit}>
      <label>CAPTCHA provider<SelectField value={captchaChoice} onValueChange={choice => {
        setCaptchaChoice(choice);
        setSiteKey(choice === currentChoice && !form.captchaManaged ? form.captchaSiteKey || '' : '');
        setSecret('');
      }} options={[
        { value: 'none', label: 'Off' },
        ...(showManaged ? [{ value: managedChoice, label: managedAvailable ? 'Managed hCaptcha' : 'Managed hCaptcha (current)' }] : []),
        ...(legacyCaptcha ? [{ value: form.captchaProvider, label: `${captchaWidgets[form.captchaProvider].title} (current)` }] : []),
        ...captchaProviders.map(provider => ({
          value: provider, label: provider === 'hcaptcha' && showManaged ? 'hCaptcha with your own keys' : captchaWidgets[provider].title,
        })),
      ]} /></label>
      {captchaManaged && <p className="product-field-hint">{managedAvailable
        ? 'Forms4Web provides the keys. Copy the updated example from Form setup to add the challenge to your site.'
        : 'Managed hCaptcha is unavailable for this form. Choose your own keys to restore verification.'}</p>}
      {legacyCaptcha && captcha === form.captchaProvider && <p className="product-field-hint">Your current challenge stays active. Change to hCaptcha or turn off CAPTCHA from this plan.</p>}
      {captcha === 'none' && form.autoresponseMessage && <p className="product-inline-note">Turning off CAPTCHA also turns off automatic replies.</p>}
      {showKeys && <div className="form-settings-fields-pair">
        <label>Public site key{!captchaWidgets[captcha].needsSiteKey && <span className="product-field-hint">Optional</span>}
          <input autoComplete="off" maxLength={200} required={captchaWidgets[captcha].needsSiteKey} value={siteKey} onChange={event => setSiteKey(event.target.value)} />
          <span className="product-field-hint">Your provider’s public key, included in the website embed when set.</span>
        </label>
        <label>CAPTCHA secret<input type="password" autoComplete="off" maxLength={500} required={!form.hasCaptchaSecret || form.captchaProvider !== captcha} value={secret} onChange={event => setSecret(event.target.value)} />
          <span className="product-field-hint">{form.hasCaptchaSecret && form.captchaProvider === captcha ? 'Leave blank to keep your saved secret.' : 'Use the private key from your CAPTCHA provider.'}</span>
        </label>
      </div>}
      {showLegacyRecaptcha && <label className="form-settings-switch">
        <span>Accept older reCAPTCHA v3 embeds<span className="product-field-hint">Enable this if your existing form sends a <code>recaptcha_response</code> token for the <code>contact</code> action.</span></span>
        <input type="checkbox" role="switch" name="allowLegacyRecaptchaV3" defaultChecked={form.allowLegacyRecaptchaV3} disabled={busy} />
      </label>}
      {captchaProviders.length < Object.keys(captchaWidgets).length && <div><UpgradeFeatureButton feature="captcha" workspace={session.workspace}>Explore paid CAPTCHA providers</UpgradeFeatureButton></div>}
      <div className="form-settings-divider">
        <label className="form-settings-switch"><span>Advanced spam filter<span className="product-field-hint">Send likely spam to the form’s spam folder before email and integration delivery.</span></span><input type="checkbox" role="switch" checked={filter} onChange={event => setFilter(event.target.checked)} /></label>
      </div>
      {filter && <label>Spam protection level<SelectField name="spamProtectionLevel" defaultValue={form.spamProtectionLevel || 'basic'}
        options={[{ value: 'basic', label: 'Basic' }, { value: 'strict', label: 'Strict' }]} />
        <span className="product-field-hint">Strict filtering catches more unsolicited traffic and can flag some legitimate submissions.</span>
      </label>}
      <div className="form-settings-divider">
        {canEditDomains ? <label>Restrict to domains<textarea name="domains" rows={3} defaultValue={form.domains?.join('\n')} placeholder="example.com" /><span className="product-field-hint">Separate exact hostnames with commas or new lines. List each subdomain individually. Leave blank to allow submissions from any website.</span></label> : <div className="form-settings-locked">
          <div><h3>Restrict to domains</h3><p>Accept submissions only from sites you specify.</p></div>
          <UpgradeFeatureButton feature="domain-restriction" workspace={session.workspace}>Unlock</UpgradeFeatureButton>
        </div>}
      </div>
      <div className="product-actions"><ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save security settings'}</ProductButton></div>
    </form>
  </SettingsSection>;
}

function FormAutoresponder({ form, session, onForm, visible }) {
  const { search } = useLocation();
  const canCustomize = ['pro', 'business'].includes(session.workspace.plan);
  const hasCaptcha = form.captchaProvider && form.captchaProvider !== 'none';
  const [enabled, setEnabled] = useState(Boolean(form.autoresponseMessage));
  const [draft, setDraft] = useState(null);
  const { busy, save } = useFormSettings(form, onForm, 'Automatic reply settings saved.');

  useEffect(() => {
    if (!hasCaptcha) setEnabled(false);
  }, [hasCaptcha]);

  function values(formElement) {
    const data = new FormData(formElement);
    return {
      autoresponseMessage: enabled ? data.get('autoresponseMessage') : '',
      ...(enabled ? {
        autoresponseSubject: data.get('autoresponseSubject'),
        autoresponseSenderName: data.get('autoresponseSenderName'),
        autoresponseLogoUrl: data.get('autoresponseLogoUrl'),
        autoresponseIncludesSubmission: data.has('autoresponseIncludesSubmission'),
      } : {}),
    };
  }

  return <SettingsSection section="autoresponder" icon={Reply} color="sky">
    {!canCustomize ? <div className="form-settings-locked"><p>Customize the reply message, subject, and sender your visitors see.</p><UpgradeFeatureButton feature="autoresponder" workspace={session.workspace}>Unlock automatic replies</UpgradeFeatureButton></div> : <>
      {!session.capabilities?.email && <p className="product-inline-note">This deployment saves your settings. Sending starts once SMTP is configured.</p>}
      {!hasCaptcha && <p className="product-inline-note"><Link to={{ search, hash: '#form-settings-security' }}>Set up CAPTCHA</Link> before enabling automatic replies.</p>}
      <form className="product-fields" onSubmit={event => {
        event.preventDefault();
        void save(values(event.currentTarget));
      }}>
        <label className="form-settings-switch"><span>Send an automatic reply<span className="product-field-hint">The form must contain an email field for the sender’s address.</span></span><input type="checkbox" role="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} /></label>
        {enabled && <>
          <div className="form-settings-fields-pair">
            <label>Sender display name<input name="autoresponseSenderName" maxLength={100} defaultValue={form.autoresponseSenderName} placeholder="Your organization" /></label>
            <FieldTemplateInput label="Subject" name="autoresponseSubject" maxLength={160} defaultValue={form.autoresponseSubject} placeholder="We received your message" />
          </div>
          <FieldTemplateInput label="Reply message" name="autoresponseMessage" rows={4} maxLength={1500} defaultValue={form.autoresponseMessage} required />
          <label>Logo URL <span className="product-field-hint">Optional</span><input name="autoresponseLogoUrl" type="url" maxLength={2000} defaultValue={form.autoresponseLogoUrl} placeholder="https://example.com/logo.png" /></label>
          <label className="form-settings-switch"><span>Include a copy of the submission</span><input name="autoresponseIncludesSubmission" type="checkbox" role="switch" defaultChecked={form.autoresponseIncludesSubmission} /></label>
        </>}
        <div className="product-actions">
          <ProductButton type="submit" disabled={busy || enabled && !hasCaptcha}>{busy ? 'Saving…' : 'Save automatic reply'}</ProductButton>
          {enabled && <ProductButton styleType="secondary" aria-haspopup="dialog" onClick={event => setDraft(values(event.currentTarget.form))}>Preview reply</ProductButton>}
        </div>
      </form>
    </>}
    {visible && draft && <NotificationPreview type="autoresponse" form={form} draft={draft} onClose={() => setDraft(null)} />}
  </SettingsSection>;
}

function RetentionImpact({ formId, onClose, onApplied }) {
  const path = `/forms/${encodeURIComponent(formId)}/retention`;
  const preview = useProductResource(path);
  const toast = useToast();
  const action = useProductAction(toast.error);
  const { data } = preview;
  const stale = action.error?.status === 409;

  function apply(close) {
    void action.run(async () => {
      const { days, expiring, expiringAttachments } = data;
      const result = await productApi(path, { method: 'POST', body: { days, expiring, expiringAttachments } });
      close();
      onApplied(result);
    });
  }

  return <WorkspaceDialog title="Apply retention to stored submissions"
    description="The saved policy already applies to new submissions. Review how it would affect entries you already have."
    onClose={onClose} busy={action.busy}>
    {close => <>
      {preview.loading && <ProductLoading label="Checking stored submissions…" />}
      <ProductNotice error={preview.error} />
      {data && <>
        <p>Saved storage policy <strong>{data.days === null ? 'Keep indefinitely' : retentionPresets.get(data.days) ?? `${data.days} days`}</strong></p>
        {data.affected > 0 ? <p>Update the expiry dates of {submissionQuantity(data.affected)} using their original submission dates.</p>
          : <p>There are no stored submissions to update.</p>}
        {data.expiring > 0 && <p><strong>{submissionQuantity(data.expiring)}{data.expiringAttachments > 0 &&
          ` and ${data.expiringAttachments.toLocaleString()} ${data.expiringAttachments === 1 ? 'attachment' : 'attachments'}`} will expire immediately.</strong> Cleanup will permanently delete them.</p>}
      </>}
      <div className="product-actions">
        <ProductButton styleType="secondary" onClick={close} disabled={action.busy}>{data?.affected > 0 ? 'Keep existing dates' : 'Close'}</ProductButton>
        {(preview.error || stale) && <ProductButton onClick={() => { action.clearError(); preview.reload(); }}>Refresh preview</ProductButton>}
        {data?.affected > 0 && !stale && <ProductButton styleType={data.expiring > 0 ? 'danger' : 'primary'} onClick={() => apply(close)} disabled={action.busy}>
          {action.busy ? 'Applying…' : 'Apply retention'}
        </ProductButton>}
      </div>
    </>}
  </WorkspaceDialog>;
}

function FormAdvanced({ form, session, onChanged, visible, busy, onSave }) {
  const toast = useToast();
  const { submissionHistoryDays, retentionDays, retentionMaxDays = 1095, canRetainIndefinitely } = session.workspace;
  const historyDays = submissionHistoryDays ?? retentionDays;
  const canChangeIntro = session.capabilities?.webhooks;
  const [introMode, setIntroMode] = useState(form.notificationIntroMode ?? (form.notificationIntro ? 'custom' : 'hidden'));
  const showCustomIntro = introMode === 'custom';
  const savedRetention = String(form.retentionDays ?? '');
  const [retention, setRetention] = useState(savedRetention);
  const [reviewRetention, setReviewRetention] = useState(false);
  const [draft, setDraft] = useState(null);
  const [availability, setAvailability] = useState(null);
  const active = availability ?? form.active;
  const choices = [...new Set([...retentionPresets.keys(), form.retentionDays])]
    .filter(days => Number.isInteger(days) && days > 0 && days <= retentionMaxDays)
    .sort((a, b) => a - b);

  function emailOptions(data) {
    return {
      emailGrouping: data.has('emailGrouping'),
      ...(canChangeIntro ? { notificationIntroMode: introMode, ...(showCustomIntro && { notificationIntro: data.get('notificationIntro') }) } : {}),
    };
  }

  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const changedRetention = retention !== savedRetention && (retention !== 'forever' || canRetainIndefinitely);
    const saved = await onSave({
      ...emailOptions(data),
      ...(changedRetention ? { retentionDays: retention === 'forever' ? retention : Number(retention) || null } : {}),
      ...(active !== form.active && { active }),
    });
    if (saved) {
      setAvailability(null);
      if (changedRetention) setReviewRetention(true);
    }
  }

  return <SettingsSection section="advanced" icon={SlidersHorizontal} color="gold">
    <form className="product-fields" onSubmit={submit}>
      <label className="form-settings-switch"><span>Email grouping<span className="product-field-hint">Turn off to give each notification a unique subject so email clients can keep messages apart.</span></span><input name="emailGrouping" type="checkbox" role="switch" defaultChecked={form.emailGrouping !== false} /></label>
      <div className="form-settings-divider">
        {canChangeIntro ? <div className="product-fields">
          <label>Email introduction<SelectField name="notificationIntroMode" value={introMode} onValueChange={setIntroMode} disabled={busy} options={[
            { value: 'default', label: 'Use standard text' }, { value: 'custom', label: 'Customize text' }, { value: 'hidden', label: 'Hide introduction' },
          ]} /></label>
          {introMode === 'default' && <p className="product-field-hint">The submitted form details are below.</p>}
          <div hidden={!showCustomIntro}>
            <FieldTemplateInput label="Custom introduction" name="notificationIntro" rows={3} maxLength={1500} defaultValue={form.notificationIntro}
              placeholder="A short note that appears above the submitted fields" disabled={busy || !showCustomIntro} required={showCustomIntro} />
          </div>
        </div> : <div className="form-settings-locked">
          <div><h3>Email introduction</h3><p>Customize or hide the introduction above the submitted fields.</p></div>
          <UpgradeFeatureButton feature="email-introduction" workspace={session.workspace}>Unlock</UpgradeFeatureButton>
        </div>}
      </div>
      <div className="product-fields form-settings-divider">
        <label>Submission storage retention<SelectField name="retentionDays" value={retention} onValueChange={setRetention} disabled={busy} options={[
          { value: '', label: `Match plan history (${historyDays} days)` },
          ...choices.map(days => ({ value: String(days), label: retentionPresets.get(days) ?? `${days} days` })),
          ...((canRetainIndefinitely || savedRetention === 'forever') ? [{
            value: 'forever', disabled: !canRetainIndefinitely,
            label: canRetainIndefinitely ? 'Keep indefinitely' : 'Keep indefinitely (saved, requires Pro or Agency)',
          }] : []),
        ]} /><span className="product-field-hint">Choose how long to store submissions. After saving a new policy, review whether to apply it to existing entries.</span></label>
        {!canRetainIndefinitely && <div className="form-settings-locked">
          <p className="product-field-hint">{retention === 'forever'
            ? `New submissions are kept for ${historyDays} days while indefinite storage is unavailable.`
            : 'Pro and Agency can keep submissions indefinitely.'}</p>
          <UpgradeFeatureButton feature="indefinite-retention" workspace={session.workspace} styleType="text">Explore indefinite storage</UpgradeFeatureButton>
        </div>}
      </div>
      <label className="form-settings-switch form-settings-divider">
        <span>Disable form submissions<span className="product-field-hint">A paused form rejects new entries. Existing submissions and settings stay available.</span></span>
        <input type="checkbox" role="switch" checked={!active} disabled={busy} onChange={event => {
          const nextActive = !event.currentTarget.checked;
          setAvailability(nextActive === form.active ? null : nextActive);
        }} />
      </label>
      <div className="product-actions">
        <ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save advanced options'}</ProductButton>
        <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy}
          onClick={event => setDraft(emailOptions(new FormData(event.currentTarget.form)))}>Preview email changes</ProductButton>
      </div>
    </form>
    {visible && draft && <NotificationPreview form={form} draft={draft} onClose={() => setDraft(null)} />}
    <div className="form-settings-divider form-settings-locked">
      <div><h3>Stored submissions</h3><p>Review the impact of applying the saved storage policy to existing entries.</p></div>
      <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy || retention !== savedRetention}
        onClick={() => setReviewRetention(true)}>Review stored submissions</ProductButton>
    </div>
    {visible && reviewRetention && <RetentionImpact formId={form.id} onClose={() => setReviewRetention(false)} onApplied={({ updated, expiring }) => {
      setReviewRetention(false);
      const message = updated ? `Updated storage for ${submissionQuantity(updated)}.` : 'The storage policy is already applied.';
      toast.success(expiring ? `${message} ${submissionQuantity(expiring)} expired and will be deleted during cleanup.` : message);
      if (updated) onChanged();
    }} />}
  </SettingsSection>;
}

export default function FormSettings({ form, session, onForm, onChanged, advancedBusy, onSaveAdvanced }) {
  const location = useLocation();
  const [current, label] = sections.find(([id]) => location.hash === `#form-settings-${id}`) ?? sections[0];
  const [visited, setVisited] = useState(() => new Set([current]));
  if (!visited.has(current)) setVisited(new Set(visited).add(current));

  function update(updated) {
    onForm(updated);
    if (updated.name !== form.name) onChanged();
  }

  const cards = {
    details: <FormDetails form={form} onForm={update} />,
    email: <FormNotifications form={form} session={session} onForm={update} visible={current === 'email'} />,
    security: <FormSecurity form={form} session={session} onForm={update} />,
    autoresponder: <FormAutoresponder form={form} session={session} onForm={update} visible={current === 'autoresponder'} />,
    advanced: <FormAdvanced form={form} session={session} onChanged={onChanged} visible={current === 'advanced'} busy={advancedBusy} onSave={onSaveAdvanced} />,
  };

  return <div className="form-settings-layout">
    <SettingsNavigation location={location} current={current} label={label} />
    <div className="form-settings-panels">
      {sections.map(([id]) => visited.has(id) && <div key={id} hidden={id !== current}>{cards[id]}</div>)}
    </div>
  </div>;
}
