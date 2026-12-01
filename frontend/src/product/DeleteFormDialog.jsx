import { useState } from 'react';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductNotice } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';

export default function DeleteFormDialog({ form, workspaceId, onClose, onDeleted }) {
  const toast = useToast();
  const [confirmation, setConfirmation] = useState('');
  const { busy, error, run } = useProductAction(failure => {
    if (failure.status !== 412) toast.error(failure);
  });
  const matches = confirmation === form.name;

  function submit(event) {
    event.preventDefault();
    if (busy || !matches) return;
    void run(async () => {
      const query = new URLSearchParams({ workspace: workspaceId });
      await productApi(`/forms/${encodeURIComponent(form.id)}?${query}`, { method: 'DELETE', body: { confirmation } });
      onDeleted();
    });
  }

  return <WorkspaceDialog title="Delete form" size="compact" danger busy={busy} onClose={onClose}
    description={<>Deleting <strong>{form.name}</strong> permanently removes its endpoint, submissions, and attachments.</>}>
    {dismiss => <form className="product-fields" onSubmit={submit}>
      {error?.status === 412 && <ProductNotice error={error} />}
      <label>Type the form name to confirm<input required name="confirmation" autoComplete="off" spellCheck={false}
        maxLength={100} value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></label>
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={dismiss} data-initial-focus>Cancel</ProductButton>
        <ProductButton styleType="danger" type="submit" disabled={busy || !matches}>{busy ? 'Deleting…' : 'Delete form'}</ProductButton>
      </div>
    </form>}
  </WorkspaceDialog>;
}
