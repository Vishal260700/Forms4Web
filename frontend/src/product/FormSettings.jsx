import { ChevronDown, Globe, KeyRound, Reply, Settings2, ShieldCheck, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductConfirm, ProductLoading, ProductNotice } from './components';
import FormNotifications from './FormNotifications';
import { captchaWidgets } from './form-installation';
import NotificationPreview, { FieldTemplateInput } from './NotificationPreview';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './form-delivery.css';

const sections = [
  ['details', 'Form details'],
  ['email', 'Email configuration'],
  ['security', 'Security settings'],
  ['autoresponder', 'Automatic replies'],
  ['advanced', 'Advanced options'],
  ['danger', 'Danger zone'],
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
  const action = useProductAction();
  const [notice, setNotice] = useState('');

  function save(body) {
    setNotice('');
    return action.run(async () => {
      const { form: updated } = await productApi(`/forms/${encodeURIComponent(form.id)}`, { method: 'PATCH', body });
      onSaved(updated);
      setNotice(message);
    });
  }

  return { ...action, notice, save };
}

function SettingsSection({ section, icon: Icon, color, children, description }) {
  const [, title] = sections.find(([id]) => id === section);
  return <section className="product-panel form-settings-panel" id={`form-settings-${section}`} aria-labelledby={`form-settings-heading-${section}`}>
    <header className="form-settings-heading">
      <span className="form-feature-icon" data-color={color}><Icon size={21} aria-hidden="true" /></span>
      <div><h2 id={`form-settings-heading-${section}`} tabIndex={-1}>{title}</h2><p>{description}</p></div>
    </header>
    {children}
  </section>;
}

function SettingsNavigation({ owner }) {
  const location = useLocation();
  const picker = useRef(null);
  const summary = useRef(null);
  const choices = sections.filter(([id]) => owner || id !== 'danger');
  const destination = choices.find(([id]) => location.hash === `#form-settings-${id}`);
  const [current, label] = destination ?? choices[0];

  useEffect(() => {
    picker.current.open = false;
    if (!destination) return;
    // Wait until the workspace shell has handled focus for this navigation.
    const frame = requestAnimationFrame(() => {
      const section = document.getElementById(`form-settings-${destination[0]}`);
      section?.querySelector('h2')?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [destination, location.key]);

  const links = <ul>{choices.map(([id, title]) => <li key={id}>
    <Link to={{ search: location.search, hash: `#form-settings-${id}` }} aria-current={id === current ? 'location' : undefined}>{title}</Link>
  </li>)}</ul>;

  return <nav className="product-panel form-settings-sidebar" aria-label="Settings sections">
    <div className="form-settings-section-list">
      <h2><Settings2 size={17} aria-hidden="true" /> On this page</h2>
      {links}
    </div>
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
  const { notice, error, busy, save } = useFormSettings(form, onForm, 'Form details saved.');
  return <SettingsSection section="details" icon={Globe} color="lilac" description="Name the form and identify the website where you use it.">
    <ProductNotice error={error}>{notice}</ProductNotice>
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
  const { notice, error, busy, save } = useFormSettings(form, updated => {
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

  return <SettingsSection section="security" icon={ShieldCheck} color="mint" description="Protect the public endpoint with spam checks, challenges, and trusted origins.">
    <ProductNotice error={error}>{notice}</ProductNotice>
    <form className="product-fields" onSubmit={submit}>
      <label>CAPTCHA provider<select value={captchaChoice} onChange={event => {
        const choice = event.target.value;
        setCaptchaChoice(choice);
        setSiteKey(choice === currentChoice && !form.captchaManaged ? form.captchaSiteKey || '' : '');
        setSecret('');
      }}>
        <option value="none">Off</option>
        {showManaged && <option value={managedChoice}>Managed hCaptcha{!managedAvailable && ' (current)'}</option>}
        {legacyCaptcha && <option value={form.captchaProvider}>{captchaWidgets[form.captchaProvider].title} (current)</option>}
        {captchaProviders.map(provider => <option key={provider} value={provider}>
          {provider === 'hcaptcha' && showManaged ? 'hCaptcha with your own keys' : captchaWidgets[provider].title}
        </option>)}
      </select></label>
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
      {captchaProviders.length < Object.keys(captchaWidgets).length && <div><UpgradeFeatureButton feature="captcha">Explore paid CAPTCHA providers</UpgradeFeatureButton></div>}
      <div className="form-settings-divider">
        <label className="form-settings-switch"><span>Advanced spam filter<span className="product-field-hint">Send likely spam to the form’s spam folder before email and integration delivery.</span></span><input type="checkbox" role="switch" checked={filter} onChange={event => setFilter(event.target.checked)} /></label>
      </div>
      {filter && <label>Spam protection level<select name="spamProtectionLevel" defaultValue={form.spamProtectionLevel || 'basic'}><option value="basic">Basic</option><option value="strict">Strict</option></select>
        <span className="product-field-hint">Strict filtering catches more unsolicited traffic and can flag some legitimate submissions.</span>
      </label>}
      <div className="form-settings-divider">
        {canEditDomains ? <label>Restrict to domains<textarea name="domains" rows={3} defaultValue={form.domains?.join('\n')} placeholder="example.com" /><span className="product-field-hint">Separate exact hostnames with commas or new lines. List each subdomain individually. Leave blank to allow submissions from any website.</span></label> : <div className="form-settings-locked">
          <div><h3>Restrict to domains</h3><p>Accept submissions only from sites you specify.</p></div>
          <UpgradeFeatureButton feature="domain-restriction">Unlock</UpgradeFeatureButton>
        </div>}
      </div>
      <div className="product-actions"><ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save security settings'}</ProductButton></div>
    </form>
  </SettingsSection>;
}

function FormAutoresponder({ form, session, onForm }) {
  const { search } = useLocation();
  const canCustomize = ['pro', 'business'].includes(session.workspace.plan);
  const hasCaptcha = form.captchaProvider && form.captchaProvider !== 'none';
  const [enabled, setEnabled] = useState(Boolean(form.autoresponseMessage));
  const [draft, setDraft] = useState(null);
  const { notice, error, busy, save } = useFormSettings(form, onForm, 'Automatic reply settings saved.');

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

  return <SettingsSection section="autoresponder" icon={Reply} color="sky" description="Send an email confirmation to the person who submitted your form.">
    {!canCustomize ? <div className="form-settings-locked"><p>Customize the reply message, subject, and sender your visitors see.</p><UpgradeFeatureButton feature="autoresponder">Unlock automatic replies</UpgradeFeatureButton></div> : <>
      <ProductNotice error={error}>{notice}</ProductNotice>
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
    {draft && <NotificationPreview type="autoresponse" form={form} draft={draft} onClose={() => setDraft(null)} />}
  </SettingsSection>;
}

function RetentionImpact({ formId, onClose, onApplied }) {
  const path = `/forms/${encodeURIComponent(formId)}/retention`;
  const preview = useProductResource(path);
  const action = useProductAction();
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
      <ProductNotice error={preview.error || action.error} />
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

function FormAdvanced({ form, session, onForm, onChanged }) {
  const { submissionHistoryDays, retentionDays, retentionMaxDays = 1095, canRetainIndefinitely } = session.workspace;
  const historyDays = submissionHistoryDays ?? retentionDays;
  const canChangeIntro = session.capabilities?.webhooks;
  const [introMode, setIntroMode] = useState(form.notificationIntroMode ?? (form.notificationIntro ? 'custom' : 'hidden'));
  const showCustomIntro = introMode === 'custom';
  const savedRetention = String(form.retentionDays ?? '');
  const [retention, setRetention] = useState(savedRetention);
  const [reviewRetention, setReviewRetention] = useState(false);
  const [retentionResult, setRetentionResult] = useState('');
  const [draft, setDraft] = useState(null);
  const choices = [...new Set([...retentionPresets.keys(), form.retentionDays])]
    .filter(days => Number.isInteger(days) && days > 0 && days <= retentionMaxDays)
    .sort((a, b) => a - b);
  const { notice, error, busy, save } = useFormSettings(form, onForm, 'Advanced options saved.');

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
    const saved = await save({
      ...emailOptions(data),
      active: !data.has('paused'),
      ...(changedRetention ? { retentionDays: retention === 'forever' ? retention : Number(retention) || null } : {}),
    });
    if (saved && changedRetention) openRetentionReview();
  }

  function openRetentionReview() {
    setRetentionResult('');
    setReviewRetention(true);
  }

  return <SettingsSection section="advanced" icon={SlidersHorizontal} color="gold" description="Fine-tune email threads, data storage, and incoming submissions.">
    <ProductNotice error={error}>{notice}</ProductNotice>
    <form className="product-fields" onSubmit={submit}>
      <label className="form-settings-switch"><span>Email grouping<span className="product-field-hint">Turn off to give each notification a unique subject so email clients can keep messages apart.</span></span><input name="emailGrouping" type="checkbox" role="switch" defaultChecked={form.emailGrouping !== false} /></label>
      <div className="form-settings-divider">
        {canChangeIntro ? <div className="product-fields">
          <label>Email introduction<select name="notificationIntroMode" value={introMode} onChange={event => setIntroMode(event.target.value)} disabled={busy}>
            <option value="default">Use standard text</option>
            <option value="custom">Customize text</option>
            <option value="hidden">Hide introduction</option>
          </select></label>
          {introMode === 'default' && <p className="product-field-hint">The submitted form details are below.</p>}
          <div hidden={!showCustomIntro}>
            <FieldTemplateInput label="Custom introduction" name="notificationIntro" rows={3} maxLength={1500} defaultValue={form.notificationIntro}
              placeholder="A short note that appears above the submitted fields" disabled={busy || !showCustomIntro} required={showCustomIntro} />
          </div>
        </div> : <div className="form-settings-locked">
          <div><h3>Email introduction</h3><p>Customize or hide the introduction above the submitted fields.</p></div>
          <UpgradeFeatureButton feature="email-introduction" title="Email introductions" description="Write your own message or hide the introduction in submission notifications.">Unlock</UpgradeFeatureButton>
        </div>}
      </div>
      <div className="product-fields form-settings-divider">
        <label>Submission storage retention<select name="retentionDays" value={retention} onChange={event => setRetention(event.target.value)} disabled={busy}>
          <option value="">Match plan history ({historyDays} days)</option>
          {choices.map(days => <option value={days} key={days}>{retentionPresets.get(days) ?? `${days} days`}</option>)}
          {(canRetainIndefinitely || savedRetention === 'forever') && <option value="forever" disabled={!canRetainIndefinitely}>
            {canRetainIndefinitely ? 'Keep indefinitely' : 'Keep indefinitely (saved, requires Pro or Agency)'}
          </option>}
        </select><span className="product-field-hint">Choose how long to store submissions. After saving a new policy, review whether to apply it to existing entries.</span></label>
        {!canRetainIndefinitely && <div className="form-settings-locked">
          <p className="product-field-hint">{retention === 'forever'
            ? `New submissions are kept for ${historyDays} days while indefinite storage is unavailable.`
            : 'Pro and Agency can keep submissions indefinitely.'}</p>
          <UpgradeFeatureButton feature="indefinite-retention" styleType="text">Explore indefinite storage</UpgradeFeatureButton>
        </div>}
      </div>
      <div className="form-settings-divider">
        <label className="form-settings-switch"><span>Pause submissions<span className="product-field-hint">Stop accepting new submissions while keeping saved ones in the inbox.</span></span><input name="paused" type="checkbox" role="switch" defaultChecked={!form.active} /></label>
      </div>
      <div className="product-actions">
        <ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save advanced options'}</ProductButton>
        <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy}
          onClick={event => setDraft(emailOptions(new FormData(event.currentTarget.form)))}>Preview email changes</ProductButton>
      </div>
    </form>
    {draft && <NotificationPreview form={form} draft={draft} onClose={() => setDraft(null)} />}
    <div className="form-settings-divider form-settings-locked">
      <div><h3>Stored submissions</h3><p>Review the impact of applying the saved storage policy to existing entries.</p></div>
      <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy || retention !== savedRetention}
        onClick={openRetentionReview}>Review stored submissions</ProductButton>
    </div>
    <ProductNotice>{retentionResult}</ProductNotice>
    {reviewRetention && <RetentionImpact formId={form.id} onClose={() => setReviewRetention(false)} onApplied={({ updated, expiring }) => {
      setReviewRetention(false);
      const message = updated ? `Updated storage for ${submissionQuantity(updated)}.` : 'The storage policy is already applied.';
      setRetentionResult(expiring ? `${message} ${submissionQuantity(expiring)} expired and will be deleted during cleanup.` : message);
      if (updated) onChanged();
    }} />}
  </SettingsSection>;
}

function FormDanger({ form, onForm, onChanged }) {
  const navigate = useNavigate();
  const rotateAction = useProductAction();
  const removeAction = useProductAction();
  const formPath = `/forms/${encodeURIComponent(form.id)}`;

  function rotate() {
    return rotateAction.run(async () => {
      const { form: updated } = await productApi(`${formPath}/rotate-key`, { method: 'POST' });
      onForm(updated);
      navigate(`/app/forms/${form.id}`);
    });
  }

  function remove() {
    return removeAction.run(async () => {
      await productApi(formPath, { method: 'DELETE' });
      onChanged();
      navigate('/app/forms', { replace: true });
    });
  }

  return <SettingsSection section="danger" icon={TriangleAlert} color="rose" description="These actions affect any website using this form.">
    <div className="form-settings-divider form-settings-locked">
      <div><h3><KeyRound size={16} aria-hidden="true" /> Replace access key</h3><p>Generate a new key and revoke the current one.</p></div>
      <ProductConfirm title="Replace this form’s key?" description="The current key stops accepting submissions as soon as the new key is created. Update your website after replacing it." confirmText="Replace access key" onConfirm={rotate} error={rotateAction.error} busy={rotateAction.busy} />
    </div>
    <div className="form-settings-divider form-settings-locked">
      <div><h3>Delete form</h3><p>Permanently remove this form and all its stored submissions.</p></div>
      <ProductConfirm title="Delete this form?" description="This permanently removes the form and its stored submissions. The access key will stop accepting requests." confirmText="Delete form" onConfirm={remove} error={removeAction.error} busy={removeAction.busy} />
    </div>
  </SettingsSection>;
}

export default function FormSettings({ form, session, onForm, onChanged }) {
  const owner = session.workspace.role === 'owner';
  function update(updated) {
    onForm(updated);
    if (updated.name !== form.name || updated.active !== form.active) onChanged();
  }

  return <div className="form-settings-layout">
    <SettingsNavigation owner={owner} />
    <div className="form-settings-panels">
      <FormDetails form={form} onForm={update} />
      <FormNotifications form={form} session={session} onForm={update} />
      <FormSecurity form={form} session={session} onForm={update} />
      <FormAutoresponder form={form} session={session} onForm={update} />
      <FormAdvanced form={form} session={session} onForm={update} onChanged={onChanged} />
      {owner && <FormDanger form={form} onForm={update} onChanged={onChanged} />}
    </div>
  </div>;
}
