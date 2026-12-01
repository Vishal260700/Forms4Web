import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductNotice, ProductSectionHeader } from './components';

function WorkspaceGeneral({ workspace, onSession }) {
  const [notice, setNotice] = useState('');
  const edit = useProductAction();
  const create = useProductAction();
  const navigate = useNavigate();

  function save(event) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    setNotice('');
    void edit.run(async () => {
      const session = await productApi('/workspace', { method: 'PATCH', body: { name } });
      onSession(session);
      setNotice('Workspace name saved.');
    });
  }

  function add(event) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    void create.run(async () => {
      const session = await productApi('/workspace', { method: 'POST', body: { name } });
      onSession(session);
      navigate('/app');
    });
  }

  return (
    <div className="product-compose-grid product-workspace-grid">
      <section className="product-panel">
        <h2>Workspace details</h2>
        <p>Your workspace keeps forms, team members, and billing together.</p>
        {workspace.role === 'owner' ? (
          <form className="product-fields" onSubmit={save}>
            <label>Workspace name<input name="name" required defaultValue={workspace.name} maxLength={100} /></label>
            <ProductNotice error={edit.error}>{notice}</ProductNotice>
            <div className="product-actions"><ProductButton type="submit" disabled={edit.busy}>{edit.busy ? 'Saving…' : 'Save workspace'}</ProductButton></div>
          </form>
        ) : <p className="product-inline-note">You are a member of {workspace.name}.</p>}
      </section>
      <section className="product-panel">
        <h2>Create a workspace</h2>
        <p>Use a separate workspace for another team or project.</p>
        <form className="product-fields" onSubmit={add}>
          <label>New workspace name<input name="name" required placeholder="Studio projects" maxLength={100} /></label>
          <ProductNotice error={create.error} />
          <div className="product-actions"><ProductButton styleType="secondary" type="submit" disabled={create.busy}><Plus size={17} aria-hidden="true" /> {create.busy ? 'Creating…' : 'Create workspace'}</ProductButton></div>
        </form>
      </section>
    </div>
  );
}

export function WorkspaceSettingsPage({ session, onSession }) {
  return (
    <>
      <ProductSectionHeader title="Workspace settings" />
      <WorkspaceGeneral workspace={session.workspace} onSession={onSession} />
    </>
  );
}
