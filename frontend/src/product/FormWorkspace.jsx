import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Code2, Inbox, Plug, Send, Settings } from 'lucide-react';
import { useState } from 'react';
import FormInbox from './FormInbox';
import FormIntegrations from './FormIntegrations';
import FormSettings from './FormSettings';
import InstallationCode from './InstallationCode';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { templates } from '../content/catalog.js';
import { apiOrigin } from '../public-origin.js';
import { productApi, useProductAction, useProductResource } from './api';
import { captchaWidgets, formSubmissionUrl, installationExamples, savedTemplateExample } from './form-installation';
import { submissionInboxPath } from './form-submission-link';
import { ProductButton, ProductCopy, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader } from './components';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import { UserJotButton } from './WorkspaceUserJot';

const tabs = [
  { id: 'setup', label: 'Form setup', icon: Code2 },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'submissions', label: 'Submissions', icon: Inbox },
  { id: 'integrations', label: 'Integrations', icon: Plug },
];

const installationTypes = [
  { id: 'html', label: 'HTML' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'react', label: 'React' },
  { id: 'astro', label: 'Astro' },
];

function formUrl(form, tab = 'setup') {
  const route = `/app/forms/${form.id}`;
  return tab === 'setup' ? route : `${route}/${tab}`;
}

function TestSubmission({ form, workspaceId, canManage, onChanged }) {
  const { busy, error, run } = useProductAction();
  const navigate = useNavigate();
  const [message, setMessage] = useState('Testing my form connection.');

  function submit(event) {
    event.preventDefault();
    void run(async () => {
      const { submissionId } = await productApi(`/forms/${encodeURIComponent(form.id)}/test-submission`, {
        method: 'POST',
        body: { message },
      });
      onChanged();
      navigate(submissionInboxPath(form.id, workspaceId, { submissionId, folder: submissionId ? 'inbox' : 'spam' }));
    });
  }

  return (
    <section className="product-panel">
      <h2>Test your endpoint</h2>
      <p>Send a sample to this inbox and its configured destinations. Its details show delivery progress. Test submissions count toward your monthly allowance.</p>
      {canManage ? (
        <form className="product-fields" onSubmit={submit}>
          <label>Test message<textarea name="message" rows={3} maxLength={2000} required value={message} onChange={(event) => setMessage(event.target.value)} /></label>
          <div className="product-actions"><ProductButton styleType="secondary" type="submit" disabled={busy || !form.active || !message.trim()}><Send size={16} aria-hidden="true" /> {busy ? 'Sending…' : 'Send test submission'}</ProductButton></div>
        </form>
      ) : <p className="product-inline-note">A form editor can send a dashboard test.</p>}
      {!form.active && canManage && <p className="product-inline-note">Resume this form in Settings before testing.</p>}
      {(form.domains?.length > 0 || captchaWidgets[form.captchaProvider]) && (
        <p className="product-inline-note">Submit from your installed website to check its CAPTCHA or allowed domain.</p>
      )}
      <ProductNotice error={error} />
    </section>
  );
}

function FormSetup({ form, session, onChanged, template }) {
  const hasTemplate = Boolean(template?.installation);
  const uploadTemplate = template?.slug === 'javascript-file-upload-form';
  const [examplesOpen, setExamplesOpen] = useState(hasTemplate);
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
    ...(canManage ? [{ tab: 'settings', hash: '#form-settings-email', icon: Settings, title: 'Configure delivery', description: 'Choose recipients and customize submission emails.' }] : []),
    { tab: 'submissions', icon: Inbox, title: 'Open submissions', description: 'Review, filter, and export the entries your form collects.' },
    ...(canManage ? [{ tab: 'integrations', icon: Plug, title: 'Connect an integration', description: 'Send submissions to a spreadsheet, channel, or webhook.' }] : []),
  ];
  if (selected === 'template') {
    examples.template = uploadTemplate && examples.upload ? examples.upload : savedTemplateExample(template, form, origin, attachmentLimits, { keyInAction });
  }
  return (
    <>
      <section className="product-panel product-access-panel">
        <div>
          <h2>Public access key</h2>
          <p>Include this key with submissions from your website.</p>
        </div>
        <div className="product-access-key"><code>{form.accessKey}</code><ProductCopy value={form.accessKey} label="Copy key" /></div>
      </section>
      <div className="product-compose-grid">
        <details className="product-panel product-install-panel installation-examples" open={examplesOpen}
          onToggle={event => setExamplesOpen(event.currentTarget.open)}>
          <summary>
            <span className="installation-examples-summary">
              <strong>Implementation examples</strong>
              <small>Choose and copy a snippet for your website.</small>
            </span>
            <ChevronDown size={20} aria-hidden="true" />
          </summary>
          {examplesOpen && <>
            <div className="product-install-method">
              <div className="product-segmented" role="group" aria-label="Access key placement">
                <button type="button" aria-pressed={!keyInAction} onClick={() => setKeyInAction(false)}>Hidden field</button>
                <button type="button" aria-pressed={keyInAction} onClick={() => setKeyInAction(true)}>Form action URL</button>
              </div>
              <p className="product-field-hint">{keyInAction ? 'Set your form method to POST and paste this URL into its action setting.' : 'Choose Form action URL if your website builder cannot add a hidden field.'}</p>
              {keyInAction && <div className="product-access-key"><code aria-label="Form action URL">{actionUrl}</code><ProductCopy value={actionUrl} label="Copy action URL" /></div>}
            </div>
            {captcha && !form.captchaSiteKey && <p className="product-inline-note">Replace <code>YOUR_SITE_KEY</code> with the public site key for {captcha.title}.</p>}
            {captcha && form.captchaSiteKey && <p className="product-inline-note">This example includes your public {captcha.title} site key.</p>}
            {selected === 'template' && template.installation.attachments && !attachments && <p className="product-inline-note">This template requires a plan that accepts file attachments.</p>}
            {selected !== 'template' && selected !== 'upload' && attachments && <label className="product-checkbox product-attachment-option"><input type="checkbox" checked={includeFiles} onChange={(event) => setIncludeFiles(event.target.checked)} /> Include a file field</label>}
            {owner && !attachments && <UpgradeFeatureButton feature="attachments" styleType="text">Add file uploads</UpgradeFeatureButton>}
            <InstallationCode options={allowedExamples} selected={selected} onSelect={setLanguage} code={examples[selected]} />
          </>}
        </details>
        <TestSubmission form={form} workspaceId={session.workspace.id} canManage={canManage} onChanged={onChanged} />
      </div>
      <div className="product-compose-grid">
        <section className="product-panel">
          <h2>Next steps</h2>
          <ul className="form-setup-next">
            {nextSteps.map(({ tab, hash, icon: Icon, title, description }) => <li key={tab}>
              <Link to={{ pathname: formUrl(form, tab), hash }}>
                <span className="product-icon-tile"><Icon size={19} aria-hidden="true" /></span>
                <span><strong>{title}</strong><small>{description}</small></span>
                <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </li>)}
          </ul>
        </section>
        <aside className="product-panel product-side-note">
          <span className="product-icon-tile" data-color="mint"><BookOpen size={22} aria-hidden="true" /></span>
          <h2>Setup help</h2>
          <p>Find installation guides, working examples, and tips for checking your first submission.</p>
          <div className="product-actions"><ProductLink styleType="secondary" to="/docs/installation">Documentation</ProductLink><UserJotButton styleType="text" target={{ to: 'messages' }}>Ask support</UserJotButton></div>
        </aside>
      </div>
    </>
  );
}

export default function FormWorkspace({ session, onChanged, onSession }) {
  const { id, tab = 'setup' } = useParams();
  const [params] = useSearchParams();
  const workspace = session.workspaces.find(item => item.id === params.get('workspace') && item.id !== session.workspace.id);
  const switchAction = useProductAction();
  const { data, loading, error, reload } = useProductResource(workspace ? null : `/forms/${encodeURIComponent(id)}`);
  const [savedForm, setSavedForm] = useState(null);
  const form = savedForm?.id === id ? savedForm : data?.form;
  const visibleTabs = session.workspace.canManageForms ? tabs : tabs.filter((item) => item.id === 'setup' || item.id === 'submissions');
  const currentTab = visibleTabs.find((item) => item.id === tab)?.id || 'setup';

  if (workspace) {
    return <section className="product-panel">
      <h2>Open {workspace.name}</h2>
      <p>{params.has('submission') ? 'This submission is in a different workspace.' : 'This form is in a different workspace.'}</p>
      <ProductNotice error={switchAction.error} />
      <div className="product-actions"><ProductButton disabled={switchAction.busy} onClick={() => {
        void switchAction.run(async () => {
          const next = await productApi('/workspace/switch', { method: 'POST', body: { id: workspace.id } });
          onSession(next);
        });
      }}>Open workspace</ProductButton><ProductLink styleType="secondary" to="/app/forms">All forms</ProductLink></div>
    </section>;
  }
  if (loading) return <ProductLoading label="Opening form…" />;
  if (error) {
    return <div className="product-panel"><ProductNotice error={error} /><div className="product-actions"><ProductLink styleType="secondary" to="/app/forms">All forms</ProductLink>{error.status !== 404 && <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>}</div></div>;
  }
  if (!form) return null;
  const template = templates.find(entry => entry.slug === (form.templateSlug ?? params.get('template')));
  const templateQuery = template && !form.templateSlug ? `?template=${template.slug}` : '';

  return (
    <div key={form.id}>
      <Link className="product-breadcrumb form-workspace-back" to="/app/forms"><ArrowLeft size={16} aria-hidden="true" /> All forms</Link>
      <ProductSectionHeader title={form.name} action={<span className="product-pill" data-state={form.active ? 'good' : 'neutral'}>{form.active ? <Check size={15} aria-hidden="true" /> : null}{form.active ? 'Active' : 'Paused'}</span>}>
        Configure how this form receives and delivers submissions.
      </ProductSectionHeader>
      <nav className="product-tabs" aria-label="Form navigation">
        {visibleTabs.map(({ id: item, label, icon: Icon }) => (
          <NavLink className="product-tab" data-current={item === currentTab || undefined} end key={item} to={`${formUrl(form, item)}${templateQuery}`}><Icon size={18} aria-hidden="true" /> {label}</NavLink>
        ))}
      </nav>
      {currentTab === 'setup' && <FormSetup form={form} session={session} onChanged={onChanged} template={template} />}
      {currentTab === 'submissions' && <FormInbox key={form.id} form={form} session={session} onChanged={onChanged} />}
      {currentTab === 'integrations' && <FormIntegrations form={form} session={session} />}
      {currentTab === 'settings' && <FormSettings form={form} session={session} onForm={setSavedForm} onChanged={onChanged} />}
    </div>
  );
}
