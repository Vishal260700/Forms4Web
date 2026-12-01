import { Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { productApi } from './api';
import { ProductButton, ProductLoading, ProductNotice } from './components';
import WorkspaceDialog from './WorkspaceDialog';

export function FieldTemplateInput({ label, name, defaultValue, maxLength, rows, placeholder, required = false, disabled = false }) {
  const id = useId();
  const field = useRef(null);
  const properties = { name, id, defaultValue, maxLength, placeholder, required, disabled, ref: field };

  function insert(token, editable = false) {
    const input = field.current;
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    if (input.value.length - end + start + token.length > maxLength) return;
    input.setRangeText(token, start, end, 'end');
    input.focus();
    if (editable) input.setSelectionRange(start + '{field:'.length, start + token.length - 1);
  }

  return <div className="form-template-field">
    <label htmlFor={id}>{label}</label>
    {rows ? <textarea {...properties} rows={rows} /> : <input {...properties} />}
    <div className="form-template-actions" aria-label="Insert field placeholder" role="group">
      <span>Insert field</span>
      <ProductButton styleType="secondary" disabled={disabled} onClick={() => insert('{field:name}')}>Name</ProductButton>
      <ProductButton styleType="secondary" disabled={disabled} onClick={() => insert('{field:email}')}>Email</ProductButton>
      <ProductButton styleType="secondary" disabled={disabled} onClick={() => insert('{field:myField}', true)}>Custom field</ProductButton>
    </div>
  </div>;
}

function SampleFieldsEditor({ initialFields, loading, onApply }) {
  const [rows, setRows] = useState(() => initialFields.map((field, index) => ({ ...field, id: index + 1 })));
  const nextId = useRef(initialFields.length + 1);

  function addField() {
    const id = nextId.current++;
    setRows(current => [...current, { id, name: '', value: '' }]);
  }

  function editField(id, change) {
    setRows(current => current.map(row => row.id === id ? { ...row, ...change } : row));
  }

  return <details className="form-preview-fields" open={initialFields.some(field => !field.value) || undefined}>
    <summary>Sample fields</summary>
    <form className="product-fields" onSubmit={event => {
      event.preventDefault();
      onApply(rows.map(({ name, value }) => ({ name, value })));
    }}>
      <p className="product-field-hint">Enter sample values for the fields used in the email, or add another field by name.</p>
      {rows.map(({ id, name, value }, index) => <div className="form-preview-field-row" key={id} role="group" aria-label={`Sample field ${index + 1}`}>
        <label>Field name<input value={name} maxLength={100} required placeholder="first_name" onChange={event => editField(id, { name: event.target.value })} /></label>
        <label>Sample value<input value={value} maxLength={1000} onChange={event => editField(id, { value: event.target.value })} /></label>
        <ProductButton styleType="secondary" aria-label={`Remove sample field ${index + 1}`} onClick={() => setRows(current => current.filter(row => row.id !== id))}>
          <Trash2 size={16} aria-hidden="true" />
        </ProductButton>
      </div>)}
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={rows.length >= 10} onClick={addField}>Add field</ProductButton>
        <ProductButton type="submit" disabled={loading}>Update preview</ProductButton>
      </div>
    </form>
  </details>;
}

export default function NotificationPreview({ type = 'notification', form, draft, template, onClose }) {
  const [preview, setPreview] = useState({});
  const [initialFields, setInitialFields] = useState(null);
  const [sampleFields, setSampleFields] = useState(undefined);
  const formId = form.id;

  useEffect(() => {
    const request = new AbortController();
    const endpoint = template ? 'notification-template-preview' : 'notification-preview';
    const body = template ? { notificationLayout: template.id } : { type, ...draft, sampleFields };
    productApi(`/forms/${encodeURIComponent(formId)}/${endpoint}`, { method: 'POST', signal: request.signal, body }).then(
      message => {
        if (request.signal.aborted) return;
        setPreview({ message });
        if (!template) setInitialFields(previous => previous ?? message.suggestedFields ?? []);
      },
      error => { if (!request.signal.aborted) setPreview({ error }); },
    );
    return () => request.abort();
  }, [draft, formId, sampleFields, template, type]);

  const { message, error } = preview;
  const loading = !message && !error;
  const title = type === 'notification' ? 'Preview submission email' : 'Preview automatic reply';
  const sender = message?.senderName && message.senderAddress
    ? `${message.senderName} <${message.senderAddress}>`
    : message?.senderName || message?.senderAddress;
  const headers = [
    ['From', sender],
    ['To', message?.to?.join(', ')],
    ['Cc', message?.cc?.join(', ')],
    ['Bcc', message?.bcc?.join(', ')],
    ['Reply-to', message?.replyTo],
    ['Subject', message?.subject],
  ];
  return <WorkspaceDialog title={template ? `Preview ${template.title} template` : title}
    description={template ? 'Sample notification' : 'See how your current settings look with sample form data.'} onClose={onClose}>
    {close => <>
      {!template && initialFields && <SampleFieldsEditor initialFields={initialFields} loading={loading} onApply={fields => {
        setPreview({});
        setSampleFields(fields);
      }} />}
      {loading && <ProductLoading label="Building preview…" />}
      <ProductNotice error={error} />
      {message && <div className="form-email-preview">
        <dl>{headers.filter(([, value]) => value).map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}</dl>
        {message.html ? <iframe title="Rendered email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={message.html} /> : <pre>{message.text}</pre>}
      </div>}
      <div className="product-actions"><ProductButton styleType="secondary" onClick={close}>Done</ProductButton></div>
    </>}
  </WorkspaceDialog>;
}
