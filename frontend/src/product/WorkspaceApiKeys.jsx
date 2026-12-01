import { Ban, KeyRound, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductConfirm, ProductCopy, ProductEmpty, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';

const supportedScopes = [
  { id: 'forms:read', title: 'List forms', initial: true },
  { id: 'submissions:read', title: 'Read submissions', initial: true },
  { id: 'submissions:write', title: 'Create submissions', initial: false },
];
const serverScope = { id: 'submissions:server', title: 'Server-only submissions' };

function RevokeKey({ apiKey, onChanged }) {
  const toast = useToast();
  const action = useProductAction(toast.error);
  return <ProductConfirm title={`Revoke ${apiKey.name}?`} description="Requests using this key will stop working immediately." confirmText="Revoke key"
    triggerIcon={Ban} triggerLabel={`Revoke ${apiKey.name}`} busy={action.busy} onConfirm={() => action.run(async () => {
    await productApi(`/workspace/api-keys/${encodeURIComponent(apiKey.id)}`, { method: 'DELETE' });
    onChanged();
    toast.success('API key revoked.');
  })} />;
}

function ApiKeyDialog({ forms, canCreate, onChanged, onClose }) {
  const [token, setToken] = useState('');
  const [formId, setFormId] = useState('');
  const [canSubmit, setCanSubmit] = useState(false);
  const [serverOnly, setServerOnly] = useState(false);
  const toast = useToast();
  const isKeyValidationError = error => [400, 422].includes(error.status) || error.message === 'Choose at least one permission.';
  const action = useProductAction(error => {
    if (!isKeyValidationError(error)) toast.error(error);
  });
  const completed = useRef(null);

  useEffect(() => {
    if (token) completed.current?.focus();
  }, [token]);

  function create(event) {
    event.preventDefault();
    if (!canCreate || action.busy) return;
    const values = new FormData(event.currentTarget);
    void action.run(async () => {
      const scopes = values.getAll('scope');
      if (!scopes.length) throw new Error('Choose at least one permission.');
      const formId = values.get('formId');
      try {
        const result = await productApi('/workspace/api-keys', {
          method: 'POST',
          body: { name: String(values.get('name')).trim(), ...(formId ? { formId } : {}), scopes },
        });
        setToken(result.token);
        onChanged();
        toast.success('API key created.');
      } catch (error) {
        if (error.status === 403) onChanged();
        throw error;
      }
    });
  }

  return (
    <WorkspaceDialog title={token ? 'Copy your API key' : 'Create an API key'}
      description={token ? 'Copy the secret now and store it on your server. It appears only once.' : 'Choose the forms and operations this credential can access.'}
      onClose={onClose} busy={action.busy}>
      {close => token ? (
        <div className="product-new-key">
          <div className="product-access-key"><code>{token}</code><ProductCopy value={token} label="Copy secret" /></div>
          <div className="product-actions"><ProductButton ref={completed} onClick={close}>Done</ProductButton></div>
        </div>
      ) : <form className="product-fields" onSubmit={create}>
        <label>Key name<input name="name" required maxLength={100} placeholder="Website reporting" data-initial-focus /></label>
        <label>Form access<SelectField name="formId" value={formId} onValueChange={id => { setFormId(id); setServerOnly(false); }}
          options={[{ value: '', label: 'All forms in this workspace' }, ...forms.map(({ id, name }) => ({ value: id, label: name }))]} /></label>
        <fieldset className="product-scope-options">
          <legend>Permissions</legend>
          {supportedScopes.map((scope) => <label className="product-checkbox" key={scope.id}>
            <input type="checkbox" name="scope" value={scope.id} defaultChecked={scope.initial}
              onChange={scope.id === 'submissions:write' ? event => { setCanSubmit(event.target.checked); setServerOnly(false); } : undefined} />{scope.title}
          </label>)}
          <p className="product-field-hint">Create submissions allows this key to send entries and trigger the selected forms’ configured delivery.</p>
          {canSubmit && formId && <>
            <label className="product-checkbox"><input type="checkbox" name="scope" value={serverScope.id} checked={serverOnly}
              onChange={event => setServerOnly(event.target.checked)} />{serverScope.title}</label>
            <p className="product-field-hint">Use this permission for a private server that sends data directly. Requests using this key skip the form’s browser CAPTCHA and allowed-site checks.</p>
          </>}
        </fieldset>
        {action.error && isKeyValidationError(action.error) && <ProductNotice error={action.error} />}
        <div className="product-actions">
          <ProductButton styleType="secondary" onClick={close} disabled={action.busy}>Cancel</ProductButton>
          <ProductButton type="submit" disabled={action.busy || !canCreate}>{action.busy ? 'Creating…' : 'Create key'}</ProductButton>
        </div>
      </form>}
    </WorkspaceDialog>
  );
}

export default function WorkspaceApiKeys({ session }) {
  const productDate = useProductDate();
  const keys = useProductResource('/workspace/api-keys', session.workspace.id);
  const forms = useProductResource('/forms', session.workspace.id);
  const [creating, setCreating] = useState(false);
  const availableKeys = keys.data?.keys || [];
  const availableForms = forms.data?.forms || [];
  const revokedKeys = keys.data?.revokedKeys || [];
  const keyLimit = keys.data?.limit;
  const paid = session.capabilities?.apiKeys;
  const atLimit = keyLimit !== undefined && availableKeys.length >= keyLimit;
  const canCreate = Boolean(paid && keys.data && forms.data && !atLimit);
  const keysToRevoke = atLimit ? availableKeys.length - keyLimit + 1 : 0;

  return (
    <>
      <ProductSectionHeader title="API keys" action={<ProductLink to="/docs/submissions-api" styleType="secondary">API reference</ProductLink>}>
        Connect your server to your own forms with scoped credentials.
      </ProductSectionHeader>
      <section className="product-panel">
        <div className="product-panel-heading">
          <div>
            <h2>Workspace keys</h2>
            {keys.data && <p>{availableKeys.length} active {availableKeys.length === 1 ? 'key' : 'keys'} · {availableKeys.length + revokedKeys.length} total</p>}
          </div>
          <div className="product-key-actions">
            {paid ? (
              <ProductButton aria-haspopup="dialog" disabled={!canCreate} onClick={() => setCreating(true)}><Plus size={17} aria-hidden="true" /> New API key</ProductButton>
            ) : (
              <UpgradeFeatureButton feature="api-keys" workspace={session.workspace} styleType="primary"><Plus size={17} aria-hidden="true" /> New API key</UpgradeFeatureButton>
            )}
          </div>
        </div>
        {keys.loading && <ProductLoading label="Loading keys…" />}
        <ProductNotice error={keys.error} />
        {keys.error && <ProductButton styleType="secondary" onClick={keys.reload}>Try again</ProductButton>}
        {paid && forms.loading && <ProductLoading label="Loading form access options…" />}
        {paid && forms.error && <><ProductNotice error={forms.error} /><ProductButton styleType="secondary" onClick={forms.reload}>Reload forms</ProductButton></>}
        {paid && atLimit && <p className="product-inline-note">This workspace can have up to {keyLimit} active keys. Revoke {keysToRevoke === 1 ? 'a key' : `${keysToRevoke} keys`} to make room.</p>}
        {keys.data && !availableKeys.length && <ProductEmpty icon={KeyRound} heading={revokedKeys.length ? 'No active API keys' : 'No API keys'}>
          {paid ? 'Create a key to use the Submissions API.' : 'Upgrade to Pro or Agency to create API keys.'}
        </ProductEmpty>}
        {availableKeys.length > 0 && (
          <ul className="product-team-list">
            {availableKeys.map((key) => {
              const formName = key.formId ? availableForms.find((form) => form.id === key.formId)?.name || 'One form' : 'All forms';
              const permissions = [...supportedScopes, serverScope].filter(scope => key.scopes.includes(scope.id)).map(scope => scope.title);
              return <li key={key.id}>
                <div className="product-row-grow">
                  <strong>{key.name}</strong>
                  <small><code>{key.prefix}…</code> · {formName}</small>
                  <small>{permissions.join(' · ')}</small>
                  <small>Last used {key.lastUsedAt ? productDate(key.lastUsedAt) : 'never'}</small>
                </div>
                <RevokeKey apiKey={key} onChanged={keys.reload} />
              </li>;
            })}
          </ul>
        )}
        {revokedKeys.length > 0 && <details className="form-settings-divider">
          <summary>Revoked keys ({revokedKeys.length})</summary>
          <ul className="product-team-list">
            {revokedKeys.map(key => <li key={key.id}>
              <div className="product-row-grow"><strong>{key.name}</strong><small><code>{key.prefix}…</code></small></div>
              <small>Revoked <time dateTime={key.revokedAt}>{productDate(key.revokedAt)}</time></small>
            </li>)}
          </ul>
        </details>}
      </section>
      {creating && <ApiKeyDialog forms={availableForms} canCreate={canCreate} onChanged={keys.reload} onClose={() => setCreating(false)} />}
    </>
  );
}
