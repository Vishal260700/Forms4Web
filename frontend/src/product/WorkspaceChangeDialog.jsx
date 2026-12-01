import { useState } from 'react';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductNotice } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';

export default function WorkspaceChangeDialog({ deleting, workspace, workspaceCount, onClose, onChanged }) {
  const [name, setName] = useState('');
  const toast = useToast();
  const action = useProductAction(error => {
    if (![400, 409, 422].includes(error.status)) toast.error(error);
  });
  const title = deleting ? 'Delete workspace' : 'Create workspace';
  const blocked = deleting && (workspaceCount < 2
    ? 'Add another workspace before deleting your only workspace.'
    : workspace.hasSubscription && 'Cancel this workspace’s active subscription before deleting it.');
  const valid = deleting ? name.trim() === workspace.name : Boolean(name.trim());

  function submit(event, close) {
    event.preventDefault();
    if (!valid || blocked || action.busy) return;
    void action.run(async () => {
      const body = deleting ? { id: workspace.id, name: name.trim() } : { name: name.trim() };
      const next = await productApi('/workspace', { method: deleting ? 'DELETE' : 'POST', body });
      close();
      onChanged(next);
      toast.success(deleting ? 'Workspace deleted.' : 'Workspace created.');
    });
  }

  return (
    <WorkspaceDialog title={title} danger={deleting} onClose={onClose} busy={action.busy}
      description={deleting ? `Permanently delete ${workspace.name} and its forms, submissions, and files. Members will lose access to this workspace.` : undefined}>
      {close => blocked ? <p>{blocked}</p> : (
        <form className="product-fields" onSubmit={event => submit(event, close)}>
          <label>{deleting ? 'Type the workspace name to confirm' : 'Workspace name'}
            <input value={name} onChange={event => setName(event.target.value)} required maxLength={100} data-initial-focus
              autoComplete="off" placeholder={deleting ? workspace.name : 'Studio projects'} />
          </label>
          {[400, 409, 422].includes(action.error?.status) && <ProductNotice error={action.error} />}
          <div className="product-actions">
            <ProductButton styleType="secondary" onClick={close} disabled={action.busy}>Cancel</ProductButton>
            <ProductButton type="submit" styleType={deleting ? 'danger' : 'primary'} disabled={action.busy || !valid}>
              {deleting ? (action.busy ? 'Deleting…' : 'Delete workspace') : (action.busy ? 'Creating…' : 'Create workspace')}
            </ProductButton>
          </div>
        </form>
      )}
    </WorkspaceDialog>
  );
}
