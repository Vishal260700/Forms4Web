import { AlignLeft, Columns2, Eye, LayoutList, Mail, Moon, PanelTop, Rows3, Sparkles, TextCursorInput, Type } from 'lucide-react';
import { useState } from 'react';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductNotice } from './components';
import NotificationPreview, { FieldTemplateInput } from './NotificationPreview';
import RecipientPicker from './RecipientPicker';
import WorkspaceDialog from './WorkspaceDialog';
import { LinkedEmailsDialog, useLinkedAddresses } from './WorkspaceLinkedEmails';
import { UpgradeBadge, UpgradeFeatureButton } from './WorkspaceUpgrade';
import './form-notifications.css';

const exampleHtml = '<h2 style="color:#61378a">{{form.name}}</h2>\n<p>From {field:name}</p>\n<p>{field:message}</p>';
const layouts = [
  { id: 'summary', title: 'Summary card', icon: PanelTop, description: 'The standard notification with a summary of each field.' },
  { id: 'plain', title: 'Plain text', icon: AlignLeft, description: 'A simple notification with one line per field.' },
  { id: 'minimal', title: 'Minimal', icon: Rows3, description: 'A quiet layout with room around field values.' },
  { id: 'letter', title: 'Letter', icon: LayoutList, description: 'A letter-style layout with more room for long responses.' },
  { id: 'modern', title: 'Modern', icon: Sparkles, description: 'A color accent and a card for each field.', pro: true },
  { id: 'elegant', title: 'Elegant', icon: Type, description: 'Serif headings with a restrained palette.', pro: true },
  { id: 'compact', title: 'Compact', icon: Columns2, description: 'A two-column view for scanning labels and values.', pro: true },
  { id: 'bold', title: 'Bold', icon: PanelTop, description: 'A strong title band and high-contrast field labels.', pro: true },
  { id: 'dark', title: 'Dark', icon: Moon, description: 'A dark background with light labels and values.', pro: true },
  { id: 'custom', title: 'Custom HTML', icon: TextCursorInput, description: 'Use your own formatting and field placeholders.', pro: true },
];

function NotificationTemplates({ form, layout, canUseProTemplates, onSelect, onClose }) {
  const [selected, setSelected] = useState(layout);
  const [preview, setPreview] = useState(null);

  return <>
    <WorkspaceDialog title="Choose an email template" description="Preview a layout with sample fields before selecting it." onClose={onClose} size="wide"
      footer={close => <>
        <ProductButton styleType="secondary" onClick={close}>Cancel</ProductButton>
        <ProductButton onClick={() => { onSelect(selected); close(); }}>Use template</ProductButton>
      </>}>
      {() => <>
        <fieldset className="form-template-options">
          <legend>Message layout</legend>
          {layouts.map(template => {
            const { id, title, icon: Icon, description, pro } = template;
            const locked = pro && !canUseProTemplates;
            return <div className={`form-template-option${locked ? ' product-upgrade-anchor' : ''}`} key={id}>
              {locked && <UpgradeBadge />}
              <label>
                <Icon size={20} aria-hidden="true" />
                <span><strong>{title}</strong><small>{description}</small></span>
                <input type="radio" name="template-choice" value={id} disabled={locked} checked={selected === id} onChange={() => setSelected(id)} />
              </label>
              <ProductButton styleType="text" aria-haspopup="dialog" aria-label={`Preview ${title} template`} onClick={() => setPreview(template)}>
                <Eye size={16} aria-hidden="true" /> Preview
              </ProductButton>
            </div>;
          })}
        </fieldset>
        {!canUseProTemplates && <div className="product-actions">
          <UpgradeFeatureButton feature="email-templates" title="Pro email templates" description="Choose from the full gallery or design a custom HTML notification." styleType="text">Explore Pro templates</UpgradeFeatureButton>
        </div>}
      </>}
    </WorkspaceDialog>
    {preview && <NotificationPreview form={form} template={preview} onClose={() => setPreview(null)} />}
  </>;
}

function savedRouting(form) {
  return {
    to: form.recipientEmails?.length ? form.recipientEmails : [form.recipientEmail].filter(Boolean),
    cc: form.ccEmails ?? [],
    bcc: form.bccEmails ?? [],
  };
}

function linkedRouting(routing, data) {
  const available = new Set(data?.addresses.map(({ email }) => email));
  const to = routing.to.filter(email => available.has(email));
  if (routing.to.length && !to.length && available.has(data?.defaultEmail)) to.push(data.defaultEmail);
  const cc = routing.cc.filter(email => available.has(email) && !to.includes(email));
  const bcc = routing.bcc.filter(email => available.has(email) && !to.includes(email) && !cc.includes(email));
  return { to, cc, bcc };
}

function blockedAddresses(routing, keys) {
  return new Map(keys.flatMap(key => routing[key].map(email => [email, key === 'to' ? 'To' : key.toUpperCase()])));
}

function CopyRecipientsDialog({ routing, data, onApply, onClose, onManage }) {
  const [draft, setDraft] = useState({ cc: routing.cc, bcc: routing.bcc });
  const selection = linkedRouting({ to: routing.to, ...draft }, data);
  const { addresses, recipientLimit } = data;
  const remaining = recipientLimit - selection.to.length;
  return <WorkspaceDialog title="Configure CC and BCC" description="BCC recipients are hidden from other recipients. Apply your choices, then save the email configuration." onClose={onClose}>
    {close => <div className="product-fields">
      <p className="product-field-hint">{selection.to.length + selection.cc.length + selection.bcc.length} / {recipientLimit} recipients selected, including To.</p>
      <RecipientPicker label="CC" addresses={addresses} value={selection.cc} limit={remaining - selection.bcc.length}
        blocked={blockedAddresses(selection, ['to', 'bcc'])} onChange={cc => setDraft(current => ({ ...current, cc }))}
        onManage={onManage} />
      <RecipientPicker label="BCC" addresses={addresses} value={selection.bcc} limit={remaining - selection.cc.length}
        blocked={blockedAddresses(selection, ['to', 'cc'])} onChange={bcc => setDraft(current => ({ ...current, bcc }))}
        onManage={onManage} />
      <div className="product-actions">
        <ProductButton styleType="secondary" onClick={close}>Cancel</ProductButton>
        <ProductButton onClick={() => { onApply(selection.cc, selection.bcc); close(); }}>Apply recipients</ProductButton>
      </div>
    </div>}
  </WorkspaceDialog>;
}

export default function FormNotifications({ form, session, onForm }) {
  const canUseProTemplates = session.capabilities?.customNotificationHtml;
  const linkedAddresses = useLinkedAddresses(session.workspace.id);
  const { data, error, loading, reload } = linkedAddresses;
  const [routingDraft, setRoutingDraft] = useState(() => savedRouting(form));
  const [notice, setNotice] = useState('');
  const [layout, setLayout] = useState(form.notificationLayout ?? 'plain');
  const [html, setHtml] = useState(form.notificationHtml ?? '');
  const [logoUrl, setLogoUrl] = useState(form.notificationLogoUrl ?? '');
  const [showTemplates, setShowTemplates] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const [managingAddresses, setManagingAddresses] = useState(false);
  const [draft, setDraft] = useState(null);
  const action = useProductAction();
  const addresses = data?.addresses ?? [];
  const limit = data?.recipientLimit ?? 1;
  const selection = linkedRouting(routingDraft, data);
  const to = limit === 1 ? selection.to.slice(0, 1) : selection.to;
  const copyCount = limit > 1 ? selection.cc.length + selection.bcc.length : 0;
  const count = to.length + copyCount;
  const canManageAddresses = session.workspace.role === 'owner';
  const manageAddresses = canManageAddresses ? () => setManagingAddresses(true) : undefined;
  const editingHtml = layout === 'custom' && canUseProTemplates;
  const savedTemplate = layouts.find(item => item.id === layout);
  const unavailableTemplate = Boolean(savedTemplate?.pro && !canUseProTemplates);
  const selectedTemplate = unavailableTemplate ? layouts.find(item => item.id === 'plain') : savedTemplate;
  const routing = limit > 1 ? {
    recipientEmails: to,
    ccEmails: selection.cc,
    bccEmails: selection.bcc,
  } : to[0] === form.recipientEmail ? {} : { recipientEmail: to[0] };

  function updateAddresses(next) {
    linkedAddresses.update(next);
    setRoutingDraft(current => linkedRouting(current, next));
  }

  function emailSettings(formElement) {
    const values = new FormData(formElement);
    return {
      ...routing,
      notificationSubject: values.get('notificationSubject'),
      notificationSenderName: values.get('notificationSenderName'),
      ...(unavailableTemplate ? {} : { notificationLayout: layout }),
      ...(editingHtml ? { notificationHtml: html, notificationLogoUrl: logoUrl } : {}),
    };
  }

  function save(event) {
    event.preventDefault();
    setNotice('');
    const formElement = event.currentTarget;
    const values = new FormData(formElement);
    void action.run(async () => {
      const { form: updated } = await productApi(`/forms/${encodeURIComponent(form.id)}`, {
        method: 'PATCH', body: {
          ...emailSettings(formElement), redirectUrl: values.get('redirectUrl'),
          allowSubmittedRedirect: values.has('allowSubmittedRedirect'),
          ...(limit > 1 ? { allowSubmittedCc: values.has('allowSubmittedCc') } : {}),
        },
      });
      setRoutingDraft(savedRouting(updated));
      setHtml(updated.notificationHtml ?? '');
      setLogoUrl(updated.notificationLogoUrl ?? '');
      onForm(updated);
      setNotice('Email configuration saved.');
    });
  }

  return <section className="product-panel form-settings-panel" id="form-settings-email" aria-labelledby="form-settings-heading-email">
    <header className="form-settings-heading">
      <span className="form-feature-icon" data-color="rose"><Mail size={21} aria-hidden="true" /></span>
      <div><h2 id="form-settings-heading-email" tabIndex={-1}>Email configuration</h2><p>Choose recipients and customize the message sent for each new submission.</p></div>
    </header>
    <ProductNotice error={error || action.error}>{notice}</ProductNotice>
    {loading && <p className="product-field-hint" role="status">Loading verified addresses…</p>}
    {error && <div className="product-actions"><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></div>}
    {data && <form className="product-fields" onSubmit={save}>
      <RecipientPicker label="Send submissions to" addresses={addresses} value={to} limit={limit - copyCount} single={limit === 1}
        disabled={action.busy} onChange={next => setRoutingDraft(current => ({ ...current, to: next }))}
        blocked={limit > 1 ? blockedAddresses(selection, ['cc', 'bcc']) : undefined}
        onManage={manageAddresses} count={{ used: count, limit }} />
      {!canManageAddresses && <p className="product-field-hint">Your workspace owner manages linked recipient addresses.</p>}
      {limit > 1 && <div className="product-notification-copies">
        <ProductButton styleType="secondary" disabled={action.busy} aria-haspopup="dialog" onClick={() => setShowCopies(true)}>Configure CC and BCC</ProductButton>
        {copyCount > 0 && <p className="product-field-hint">{selection.cc.length} CC · {selection.bcc.length} BCC</p>}
      </div>}
      {limit > 1 && <label className="form-settings-switch">
        <span>Allow CC from website submissions<span className="product-field-hint">A submitted <code>ccemail</code> field can add verified workspace addresses within your plan limit.</span></span>
        <input name="allowSubmittedCc" type="checkbox" role="switch" defaultChecked={form.allowSubmittedCc} />
      </label>}
      {limit <= 1 && <div className="form-settings-locked">
        <p className="product-field-hint">Add more recipients or send a copy with CC or BCC.</p>
        <UpgradeFeatureButton feature="email-recipients" title="Multiple email recipients" description="Send submissions to additional verified addresses, including CC and BCC.">Unlock CC and BCC</UpgradeFeatureButton>
      </div>}
      <FieldTemplateInput label="Subject" name="notificationSubject" maxLength={160} defaultValue={form.notificationSubject} placeholder="New message from {field:name}" />
      <label>Sender display name <span className="product-field-hint">Optional</span><input name="notificationSenderName" maxLength={100} defaultValue={form.notificationSenderName} placeholder="Website contact form" /><span className="product-field-hint">Overrides a submitted <code>from_name</code>. The service keeps its verified sending address.</span></label>
      <label>After-submit redirect <span className="product-field-hint">Optional</span><input name="redirectUrl" type="url" defaultValue={form.redirectUrl} placeholder="https://example.com/thanks" maxLength={2000} /><span className="product-field-hint">Use this URL as the default confirmation for native HTML submissions.</span></label>
      <label className="form-settings-switch">
        <span>Allow a redirect from the HTML form<span className="product-field-hint">A hidden <code>redirect</code> field can point to an HTTPS page on the submitting site’s host and port.</span></span>
        <input name="allowSubmittedRedirect" type="checkbox" role="switch" defaultChecked={form.allowSubmittedRedirect === true} />
      </label>
      <div className="form-settings-divider form-preview-controls">
        <div><h3>Email template</h3><p>{selectedTemplate?.title}</p></div>
        <div className="product-actions">
          <ProductButton styleType="secondary" aria-haspopup="dialog" onClick={() => setShowTemplates(true)}>Change template</ProductButton>
          <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={!to.length || count > limit}
            onClick={event => setDraft(emailSettings(event.currentTarget.form))}>Preview email</ProductButton>
        </div>
      </div>
      {unavailableTemplate && <p className="product-field-hint">Notifications use Plain text on this plan. Upgrade to restore your saved {savedTemplate.title} template.</p>}
      {editingHtml && <>
        <label>HTML template<textarea rows={8} maxLength={12000} required spellCheck={false} value={html} placeholder={exampleHtml} onChange={event => setHtml(event.target.value)} />
          <span className="product-field-hint">Use headings, paragraphs, lists, tables, fixed HTTPS links, and inline styles for color, typography, and spacing. Insert fields as text with <code>{'{field:message}'}</code>.</span>
        </label>
        <label>Notification logo URL <span className="product-field-hint">Optional</span>
          <input type="url" maxLength={2000} placeholder="https://example.com/logo.png" value={logoUrl} onChange={event => setLogoUrl(event.target.value)} />
          <span className="product-field-hint">Use a fixed HTTPS image URL. The preview marks where the logo appears in delivered emails.</span>
        </label>
      </>}
      {count > limit && <p className="product-field-hint" role="status">Remove recipients until the selection fits your plan.</p>}
      <div className="product-actions"><ProductButton type="submit" disabled={action.busy || !to.length || count > limit}>{action.busy ? 'Saving…' : 'Save email configuration'}</ProductButton></div>
    </form>}
    {showCopies && data && <CopyRecipientsDialog routing={selection} data={data} onManage={manageAddresses}
      onApply={(cc, bcc) => setRoutingDraft(current => ({ ...current, cc, bcc }))} onClose={() => setShowCopies(false)} />}
    {managingAddresses && <LinkedEmailsDialog session={session} resource={linkedAddresses} onChange={updateAddresses} onClose={() => setManagingAddresses(false)} />}
    {showTemplates && <NotificationTemplates form={form} layout={selectedTemplate?.id ?? 'plain'} canUseProTemplates={canUseProTemplates} onSelect={setLayout} onClose={() => setShowTemplates(false)} />}
    {draft && <NotificationPreview form={form} draft={draft} onClose={() => setDraft(null)} />}
  </section>;
}
