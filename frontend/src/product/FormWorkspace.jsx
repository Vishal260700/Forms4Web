import { ChevronDown, Database, Globe, RefreshCw, Send, Settings, Webhook } from 'lucide-react';
import { useRef, useState } from 'react';
import FormInbox from './FormInbox';
import FormIntegrations from './FormIntegrations';
import FormSettings from './FormSettings';
import InstallationCode from './InstallationCode';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { templates } from '../content/catalog.js';
import { apiOrigin } from '../public-origin.js';
import { productApi, useProductAction, useProductResource } from './api';
import { captchaWidgets, formSubmissionUrl, installationExamples, savedTemplateExample } from './form-installation';
import { submissionInboxPath } from './form-submission-link';
import { ProductButton, ProductConfirm, ProductCopy, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader } from './components';
import { useToast } from './Toast';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import { UserJotButton } from './WorkspaceUserJot';
import './form-setup.css';

const tabs = [
  { id: 'setup', label: 'Form Setup', icon: Globe },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'submissions', label: 'Submissions', icon: Database },
  { id: 'integrations', label: 'Integrations', icon: Webhook },
];

const installationTypes = [
  { id: 'html', label: 'HTML' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'react', label: 'React' },
  { id: 'astro', label: 'Astro' },
];

const defaultTestMessage = 'Testing my form connection.';

function formUrl(form, tab = 'setup') {
  const route = `/app/forms/${form.id}`;
  return tab === 'setup' ? route : `${route}/${tab}`;
}

function TestSubmission({ form, workspaceId, canManage, onChanged }) {
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);
  const navigate = useNavigate();
  const [message, setMessage] = useState('');

  function submit(event) {
    event.preventDefault();
    void run(async () => {
      const { submissionId } = await productApi(`/forms/${encodeURIComponent(form.id)}/test-submission`, {
        method: 'POST',
        body: { message: message.trim() || defaultTestMessage },
      });
      onChanged();
      if (submissionId) toast.success('Test submission sent.');
      else toast.info('Test submission was flagged as spam.');
      navigate(submissionInboxPath(form.id, workspaceId, { submissionId, folder: submissionId ? 'inbox' : 'spam' }));
    });
  }

  return (
    <section className="form-setup-test">
      <form onSubmit={submit}>
        <div className="form-setup-test-row">
          <div>
            <h3>Test your form</h3>
            <p>{canManage ? 'Send a sample to your inbox and configured destinations. Tests count toward your monthly allowance.' : 'A form editor can send a test from this page.'}</p>
            {!form.active && canManage && <p>Turn on the form to send a test submission.</p>}
            {(form.domains?.length > 0 || captchaWidgets[form.captchaProvider]) && (
              <p>Submit from your website to check its CAPTCHA or allowed domain.</p>
            )}
          </div>
          {canManage && <ProductButton type="submit" disabled={busy || !form.active}><Send size={16} aria-hidden="true" /> {busy ? 'Sending…' : 'Send test submission'}</ProductButton>}
        </div>
        {canManage && <details className="form-setup-disclosure">
          <summary>Customize test message <ChevronDown size={15} aria-hidden="true" /></summary>
          <div className="product-fields">
            <label>Message<textarea name="message" rows={2} maxLength={2000} value={message} placeholder={defaultTestMessage}
              onChange={event => setMessage(event.target.value)} disabled={busy} /></label>
          </div>
        </details>}
      </form>
    </section>
  );
}

function FormSetup({ form, session, onChanged, onForm, template }) {
  const toast = useToast();
  const rotateAction = useProductAction(toast.error);
  const hasTemplate = Boolean(template?.installation);
  const uploadTemplate = template?.slug === 'javascript-file-upload-form';
  const [language, setLanguage] = useState(hasTemplate ? 'template' : 'html');
  const [includeFiles, setIncludeFiles] = useState(false);
  const [keyInAction, setKeyInAction] = useState(false);
  const origin = apiOrigin();
  const actionUrl = formSubmissionUrl(origin, form.accessKey);
  const captcha = captchaWidgets[form.captchaProvider];
  const attachments = session.capabilities?.attachments;
  const attachmentLimits = attachments ? session.capabilities.attachmentLimits : null;
  const examples = installationExamples(form, includeFiles && attachments, origin, attachmentLimits, { keyInAction });
  const allowedExamples = [
    ...(hasTemplate ? [{ id: 'template', label: 'Template' }] : []),
    ...installationTypes,
    ...(examples.upload ? [{ id: 'upload', label: 'Drag & drop' }] : []),
  ];
  const selected = allowedExamples.some(type => type.id === language) ? language : uploadTemplate && examples.upload ? 'upload' : 'html';
  const owner = session.workspace.role === 'owner';
  const canManage = session.workspace.canManageForms;
  const nextSteps = [
    ...(canManage ? [{ tab: 'settings', hash: '#form-settings-email', icon: Settings, title: 'Configure email' }] : []),
    { tab: 'submissions', icon: Database, title: 'Open submissions' },
    ...(canManage ? [{ tab: 'integrations', icon: Webhook, title: 'Connect an integration' }] : []),
  ];
  if (selected === 'template') {
    examples.template = uploadTemplate && examples.upload ? examples.upload : savedTemplateExample(template, form, origin, attachmentLimits, { keyInAction });
  }

  function rotateKey() {
    return rotateAction.run(async () => {
      const { form: updated } = await productApi(`/forms/${encodeURIComponent(form.id)}/rotate-key`, { method: 'POST' });
      onForm(updated);
      toast.success('Access key replaced.');
    });
  }

  return (
    <>
      <section className="product-panel form-setup-key">
        <h2>Public access key</h2>
        <div className="product-access-key">
          <code>{form.accessKey}</code><ProductCopy value={form.accessKey} label="Copy key" />
          {owner && <ProductConfirm title="Replace this form’s key?"
            description="The current key stops accepting submissions as soon as the new key is created. Update your website after replacing it."
            confirmText="Replace access key" triggerIcon={RefreshCw} onConfirm={rotateKey} busy={rotateAction.busy} />}
        </div>
      </section>
      <section className="product-panel form-setup-install">
        <h2>Install on your website</h2>
        <p>Choose an example and paste it into your site.</p>
        {captcha && !form.captchaSiteKey && <p className="form-setup-note">Replace <code>YOUR_SITE_KEY</code> with your public {captcha.title} site key.</p>}
        {selected === 'template' && template.installation.attachments && !attachments && <p className="form-setup-note">This template requires a plan that accepts file attachments.</p>}
        <InstallationCode options={allowedExamples} selected={selected} onSelect={setLanguage} code={examples[selected]} />
        <details className="form-setup-disclosure">
          <summary>Snippet options <ChevronDown size={15} aria-hidden="true" /></summary>
          <div className="form-setup-options">
            <div className="product-segmented" role="group" aria-label="Access key placement">
              <button type="button" aria-pressed={!keyInAction} onClick={() => setKeyInAction(false)}>Hidden field</button>
              <button type="button" aria-pressed={keyInAction} onClick={() => setKeyInAction(true)}>Form action URL</button>
            </div>
            <p className="product-field-hint">{keyInAction ? 'Set your form method to POST and paste this URL into its action setting.' : 'Choose Form action URL if your website builder cannot add a hidden field.'}</p>
            {keyInAction && <div className="product-access-key"><code aria-label="Form action URL">{actionUrl}</code><ProductCopy value={actionUrl} label="Copy action URL" /></div>}
            {selected !== 'template' && selected !== 'upload' && attachments && <label className="product-attachment-option"><input type="checkbox" checked={includeFiles} onChange={(event) => setIncludeFiles(event.target.checked)} /> Include a file field</label>}
            {owner && !attachments && <UpgradeFeatureButton feature="attachments" workspace={session.workspace} styleType="text">Add file uploads</UpgradeFeatureButton>}
          </div>
        </details>
        <TestSubmission form={form} workspaceId={session.workspace.id} canManage={canManage} onChanged={onChanged} />
      </section>
      <div className="form-setup-help">
        <section>
          <h2>Next steps</h2>
          <ul className="form-setup-next">
            {nextSteps.map(({ tab, hash, icon: Icon, title }) => <li key={tab}>
              <Link to={{ pathname: formUrl(form, tab), hash }}>
                <Icon size={16} aria-hidden="true" />{title}
              </Link>
            </li>)}
          </ul>
        </section>
        <aside>
          <h2>Setup help</h2>
          <div className="product-actions"><ProductLink styleType="text" to="/docs/installation">Documentation</ProductLink><UserJotButton styleType="text" target={{ to: 'messages' }}>Ask support</UserJotButton></div>
        </aside>
      </div>
    </>
  );
}

function FormWorkspaceContent({ currentForm, tab, templateSlug, session, onChanged, onSummaryChanged }) {
  const toast = useToast();
  const statusAction = useProductAction(toast.error);
  const savingOptions = useRef(false);
  const [form, setForm] = useState(currentForm);
  const canManage = session.workspace.canManageForms;
  const visibleTabs = canManage ? tabs : tabs.filter((item) => item.id === 'setup' || item.id === 'submissions');
  const currentTab = visibleTabs.find((item) => item.id === tab)?.id || 'setup';
  const template = templates.find(entry => entry.slug === (form.templateSlug ?? templateSlug));
  const templateQuery = template && !form.templateSlug ? `?template=${template.slug}` : '';
  const tabCounts = { submissions: currentForm.submissionCount, integrations: currentForm.activeIntegrationCount };

  async function saveOptions(body, advanced = false) {
    if (savingOptions.current) return false;
    savingOptions.current = true;
    try {
      return await statusAction.run(async () => {
        const query = new URLSearchParams({ workspace: session.workspace.id });
        const { form: updated } = await productApi(`/forms/${encodeURIComponent(form.id)}?${query}`, { method: 'PATCH', body });
        setForm(current => ({
          ...current,
          ...(advanced && { emailGrouping: updated.emailGrouping, notificationIntroMode: updated.notificationIntroMode,
            notificationIntro: updated.notificationIntro, retentionDays: updated.retentionDays }),
          ...(body.active !== undefined && { active: updated.active }),
        }));
        if (body.active !== undefined) onChanged();
        toast.success(advanced ? 'Advanced options saved.' : updated.active ? 'Form activated.' : 'Form deactivated.');
      });
    } finally {
      savingOptions.current = false;
    }
  }

  function updateForm(updated) {
    // A separate edit may finish after the switch has saved a new status.
    setForm(current => ({ ...updated, active: current.active }));
  }

  return (
    <div className="form-workspace">
      <ProductSectionHeader title={form.name} action={
        <label className="form-status-control">
          <input type="checkbox" role="switch" aria-label="Accept submissions" checked={form.active}
            disabled={!canManage} aria-disabled={statusAction.busy || undefined}
            onChange={event => void saveOptions({ active: event.currentTarget.checked })} />
        </label>
      } />
      <nav className="product-tabs" aria-label="Form navigation">
        {visibleTabs.map(({ id: item, label, icon: Icon }) => {
          const count = tabCounts[item];
          const badge = count == null ? null : Number(count).toLocaleString();
          const countLabel = item === 'integrations' ? `${badge} live` : `${badge} in inbox`;
          return <Link className="product-tab" aria-current={item === currentTab ? 'page' : undefined} key={item}
            aria-label={badge === null ? undefined : `${label}, ${countLabel}`} to={`${formUrl(form, item)}${templateQuery}`}>
            <Icon size={18} aria-hidden="true" /> {label}
            {badge !== null && <span className="product-tab-count" aria-hidden="true" title={countLabel}>{badge}</span>}
          </Link>;
        })}
      </nav>
      {currentTab === 'setup' && <FormSetup form={form} session={session} onChanged={onChanged} onForm={updateForm} template={template} />}
      {currentTab === 'submissions' && <FormInbox key={form.id} form={form} session={session} onChanged={onChanged} onSummaryChanged={onSummaryChanged} />}
      {currentTab === 'integrations' && <FormIntegrations form={form} session={session} onSummaryChanged={onSummaryChanged} />}
      {currentTab === 'settings' && <FormSettings form={form} session={session} onForm={updateForm} onChanged={onChanged}
        advancedBusy={statusAction.busy} onSaveAdvanced={body => saveOptions(body, true)} />}
    </div>
  );
}

export default function FormWorkspace({ session, onChanged, onSession }) {
  const { id, tab = 'setup' } = useParams();
  const [params] = useSearchParams();
  const toast = useToast();
  const workspace = session.workspaces.find(item => item.id === params.get('workspace') && item.id !== session.workspace.id);
  const switchAction = useProductAction(toast.error);
  const { data, loading, error, reload } = useProductResource(workspace ? null : `/forms/${encodeURIComponent(id)}`, session.workspace.id, 30_000);

  function refreshForm() {
    reload();
    onChanged();
  }

  if (workspace) {
    return <section className="product-panel">
      <h2>Open {workspace.name}</h2>
      <p>{params.has('submission') ? 'This submission is in a different workspace.' : 'This form is in a different workspace.'}</p>
      <div className="product-actions"><ProductButton disabled={switchAction.busy} onClick={() => {
        void switchAction.run(async () => {
          const next = await productApi('/workspace/switch', { method: 'POST', body: { id: workspace.id } });
          onSession(next);
          toast.success(`Opened ${workspace.name}.`);
        });
      }}>Open workspace</ProductButton><ProductLink styleType="secondary" to="/app/forms">All forms</ProductLink></div>
    </section>;
  }
  if (loading) return <ProductLoading label="Opening form…" />;
  if (error && (!data || error.status === 403 || error.status === 404)) {
    return <div className="product-panel"><ProductNotice error={error} /><div className="product-actions"><ProductLink styleType="secondary" to="/app/forms">All forms</ProductLink>{error.status !== 404 && <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>}</div></div>;
  }
  return data?.form ? <FormWorkspaceContent key={data.form.id} currentForm={data.form} tab={tab} templateSlug={params.get('template')}
    session={session} onChanged={refreshForm} onSummaryChanged={reload} /> : null;
}
