import { ArrowUpRight, Pencil, Trash2, Unplug, Webhook } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { featurePlanOptions } from './billing-features';
import { ProductButton, ProductConfirm, ProductCopy, ProductIconButton, ProductLoading, ProductNotice } from './components';
import GooglePickerSettings from './GooglePickerSettings';
import GoogleSheetsSettings from './GoogleSheetsSettings';
import IntegrationDeliverySwitch from './IntegrationDeliverySwitch';
import IntegrationTest from './IntegrationTest';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeBadge, UpgradeFeatureButton } from './WorkspaceUpgrade';
import { useWorkspaceUserJot } from './WorkspaceUserJot';
import './form-delivery.css';

const integrations = [
  { id: 'google-sheets', name: 'Google Sheets', logo: 'google-sheets.svg', description: 'Add each submission as a row in a spreadsheet.', guide: '/integrations/google-sheets' },
  { id: 'telegram', name: 'Telegram', logo: 'telegram.svg', description: 'Forward submissions to a private chat or group.', guide: '/integrations/telegram', endpoint: 'Telegram bot endpoint' },
  { id: 'slack', name: 'Slack', logo: 'slack.png', description: 'Send a notification to the Slack channel where your team works.', guide: '/integrations/slack', endpoint: 'Slack incoming webhook URL' },
  { id: 'discord', name: 'Discord', logo: 'discord.svg', description: 'Post new submissions to a Discord channel.', guide: '/integrations/discord', endpoint: 'Discord channel webhook URL' },
  { id: 'json', name: 'Webhook', description: 'Send signed JSON events to your service or to Zapier, Make, or n8n.', guide: '/integrations/webhooks', endpoint: 'Webhook URL' },
  { id: 'notion', name: 'Notion', logo: 'notion.svg', description: 'Create a database entry for each new submission.', guide: '/integrations/notion' },
];
const existingAirtable = { id: 'airtable', name: 'Airtable', description: 'Manage Airtable destinations already connected to this form.' };
const switchSetupProviders = new Set(['telegram', 'slack', 'discord', 'json']);

function IntegrationCardControl({ id, name, description, paid, connected, resume, busy, delivery, workspace, onOpen }) {
  const showSetupSwitch = switchSetupProviders.has(id) && !connected;
  if (!paid && !connected) {
    return <UpgradeFeatureButton feature={id === 'json' ? 'webhooks' : id} workspace={workspace} title={name} description={description}
      renderTrigger={showSetupSwitch ? (open, badge) => <IntegrationDeliverySwitch name={name} enabled={false}
        disabled={busy} opensDialog describedBy={badge} onChange={open} /> : undefined}>
      {id === 'google-sheets' ? 'Connect Google Sheets' : `Unlock ${name}`}
    </UpgradeFeatureButton>;
  }

  const action = connected ? 'Manage' : id === 'google-sheets' ? 'Connect' : 'Set up';
  return <>
    {(showSetupSwitch || delivery) && <IntegrationDeliverySwitch name={delivery?.name ?? name} enabled={delivery?.enabled ?? false}
      disabled={busy} opensDialog={showSetupSwitch} onChange={delivery?.onChange ?? onOpen} />}
    {!showSetupSwitch && <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy} onClick={onOpen}>
      {resume ? 'Resume Telegram setup' : `${action} ${name}`}
    </ProductButton>}
  </>;
}

function IntegrationRequest({ onClose }) {
  const { open, busy } = useWorkspaceUserJot();
  const toast = useToast();
  const [name, setName] = useState('');
  const [details, setDetails] = useState('');

  async function submit(event, close) {
    event.preventDefault();
    if (busy || !name.trim() || !details.trim()) return;
    const service = name.trim().replace(/\s+/g, ' ');
    const text = `Integration request for ${service}\n\n${details.trim()}`;
    if (await open({ to: 'messages', compose: { text } }, { showError: false })) close();
    else toast.error('UserJot could not open. Your draft is ready when you retry.');
  }

  return <WorkspaceDialog title="Request an integration" description="Tell us which tool to connect and how you would use it. Review the draft in UserJot before sending." busy={busy} onClose={onClose}>
    {close => <form className="product-fields" onSubmit={event => void submit(event, close)}>
      <label>Integration name<input value={name} onChange={event => setName(event.target.value)} maxLength={100} required disabled={busy} data-initial-focus /></label>
      <label>What should the integration do?<textarea value={details} onChange={event => setDetails(event.target.value)} rows={5} maxLength={2400} required disabled={busy} /></label>
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={busy} onClick={close}>Cancel</ProductButton>
        <ProductButton type="submit" disabled={busy || !name.trim() || !details.trim()}>{busy ? 'Opening UserJot…' : 'Continue in UserJot'}</ProductButton>
      </div>
    </form>}
  </WorkspaceDialog>;
}

function AirtableFields({ destination, busy, focusEndpoint }) {
  const saved = destination?.airtable;
  const [mappings, setMappings] = useState(() => (saved?.mappings ?? []).map((mapping, index) => ({ ...mapping, key: index })));
  const nextKey = useRef(mappings.length);

  return <>
    <label>Airtable personal access token
      <input name="airtableToken" type="password" autoComplete="off" spellCheck={false} maxLength={512} required={!destination}
        data-initial-focus={focusEndpoint || undefined} />
      <span className="product-field-hint">{destination ? 'Leave blank to keep the saved token.'
        : 'Grant schema.bases:read and data.records:write access to this base.'}</span>
    </label>
    <label>Airtable base ID
      <input name="airtableBaseId" autoComplete="off" spellCheck={false} placeholder="app…" pattern="app[A-Za-z0-9]{14}" maxLength={17}
        defaultValue={saved?.baseId} required />
    </label>
    <label>Airtable table ID
      <input name="airtableTableId" autoComplete="off" spellCheck={false} placeholder="tbl…" pattern="tbl[A-Za-z0-9]{14}" maxLength={17}
        defaultValue={saved?.tableId} required />
    </label>
    <label>Submission ID column
      <input name="airtableSubmissionColumn" maxLength={150} defaultValue={saved?.submissionColumn ?? 'Submission ID'} required />
      <span className="product-field-hint">Enter the name or field ID of a single line text column reserved for Forms4Web submission IDs.</span>
    </label>
    <label>Response JSON column
      <input name="airtableResponseColumn" maxLength={150} defaultValue={saved?.responseColumn ?? 'Response JSON'} required />
      <span className="product-field-hint">Enter the name or field ID of a long text column for the submission data.</span>
    </label>
    <fieldset className="form-webhook-headers">
      <legend>Additional field mappings</legend>
      <p className="product-field-hint">Copy individual form fields to single line or long text columns. Use field names as they appear in your inbox.</p>
      {mappings.map(({ key, source, column }, index) => <div key={key} className="form-webhook-header">
        <label>Form field {index + 1}<input name="airtableSource" maxLength={100} defaultValue={source} placeholder="email" required /></label>
        <label>Airtable column {index + 1}<input name="airtableColumn" maxLength={150} defaultValue={column} placeholder="Email" required /></label>
        <ProductIconButton icon={Trash2} label={`Remove mapping ${index + 1}`} danger disabled={busy}
          onClick={() => setMappings(current => current.filter(mapping => mapping.key !== key))} />
      </div>)}
      <ProductButton styleType="secondary" disabled={busy || mappings.length >= 10} onClick={() => {
        const key = nextKey.current++;
        setMappings(current => [...current, { key }]);
      }}>Add mapping</ProductButton>
    </fieldset>
  </>;
}

function IntegrationEditor({ integration, destination, customHeaders, onSave, onCancel, busy, focusEndpoint }) {
  const canConfigureHeaders = customHeaders && integration.id === 'json' && destination?.id !== 'legacy';
  const isNotion = integration.id === 'notion';
  const isAirtable = integration.id === 'airtable';
  const [headers, setHeaders] = useState(() => (destination?.headerNames ?? []).map(name => ({
    key: `saved-${name}`, name, value: '', saved: true,
  })));
  const nextHeader = useRef(0);

  function updateHeader(key, changes) {
    setHeaders(current => current.map(header => header.key === key ? { ...header, ...changes } : header));
  }

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = data.get('name')?.trim();
    const url = data.get('url')?.trim();
    const chatId = data.get('chatId')?.trim();
    const notionToken = data.get('notionToken')?.trim();
    const notionDataSourceId = data.get('notionDataSourceId')?.trim();
    const airtableToken = data.get('airtableToken')?.trim();
    const payloadFormat = data.get('payloadFormat');
    const customHeaders = headers.filter(header => !url || !header.saved || header.value)
      .map(header => ({ name: header.name.trim(), ...(header.value && { value: header.value }) }));
    const mappedColumns = data.getAll('airtableColumn');
    const airtable = isAirtable ? {
      ...(airtableToken && { token: airtableToken }),
      baseId: data.get('airtableBaseId').trim(), tableId: data.get('airtableTableId').trim(),
      submissionColumn: data.get('airtableSubmissionColumn').trim(), responseColumn: data.get('airtableResponseColumn').trim(),
      mappings: data.getAll('airtableSource').map((source, index) => ({ source: source.trim(), column: mappedColumns[index].trim() })),
    } : undefined;
    onSave({ format: integration.id, ...(name ? { name } : {}), ...(url ? { url } : {}), ...(payloadFormat && { payloadFormat }),
      ...(chatId !== undefined ? { chatId } : {}), ...(canConfigureHeaders && { headers: customHeaders }),
      ...(isNotion && { notionDataSourceId, ...(notionToken && { notionToken }) }), ...(airtable && { airtable }) });
  }

  return <form className="product-fields" onSubmit={submit}>
    {destination?.id !== 'legacy' && <label>Destination name <span className="product-field-hint">Optional</span><input name="name" maxLength={80} placeholder={integration.name} defaultValue={destination?.name || ''} /></label>}
    {!isNotion && !isAirtable && !destination?.managed && <label>{integration.endpoint}
      <input name="url" type={integration.id === 'telegram' ? 'password' : 'url'} autoComplete="off" spellCheck={false} maxLength={2000} placeholder={integration.id === 'telegram' ? 'https://api.telegram.org/bot…/sendMessage' : 'https://'} required={!destination} data-initial-focus={focusEndpoint || undefined} />
      {destination && <span className="product-field-hint">Leave blank to keep the saved endpoint on {destination.hostname}.</span>}
    </label>}
    {isNotion && <>
      <label>Notion connection token
        <input name="notionToken" type="password" autoComplete="off" spellCheck={false} maxLength={512} required={!destination} data-initial-focus={focusEndpoint || undefined} />
        <span className="product-field-hint">{destination ? 'Leave blank to keep the saved token.' : 'Use an internal connection with Read content and Insert content access to the database.'}</span>
      </label>
      <label>Notion data source ID
        <input name="notionDataSourceId" autoComplete="off" spellCheck={false} maxLength={36} defaultValue={destination?.dataSourceId ?? ''} required />
        <span className="product-field-hint">In the Notion database menu, choose Manage data sources, then Copy data source ID.</span>
      </label>
    </>}
    {isAirtable && <AirtableFields destination={destination} busy={busy} focusEndpoint={focusEndpoint} />}
    {integration.id === 'telegram' && !destination?.managed && <label>Telegram chat ID<input name="chatId" maxLength={32} required defaultValue={destination?.chatId || ''} /></label>}
    {integration.id === 'json' && <label>Payload format
      <SelectField name="payloadFormat" defaultValue={destination?.payloadFormat ?? 'event'} options={[
        { value: 'event', label: 'Event details' }, { value: 'fields', label: 'Form fields' },
      ]} />
      <span className="product-field-hint">Choose Form fields to map named fields directly in tools like Zapier, Make, and n8n.</span>
    </label>}
    {canConfigureHeaders && <fieldset className="form-webhook-headers">
      <legend>Request headers</legend>
      {Boolean(destination?.headerNames?.length) && <p className="product-field-hint">Leave a value blank to keep it. Entering a URL clears any saved values left blank.</p>}
      {headers.map((header, index) => <div key={header.key} className="form-webhook-header">
        <label>Name<input value={header.name} readOnly={header.saved} required maxLength={64} placeholder="Authorization"
          onChange={event => updateHeader(header.key, { name: event.target.value })} /></label>
        <label>Value<input type="password" autoComplete="off" value={header.value} required={!header.saved} maxLength={2048}
          placeholder={header.saved ? 'Saved value' : undefined} onChange={event => updateHeader(header.key, { value: event.target.value })} /></label>
        <ProductIconButton icon={Trash2} label={`Remove header ${header.name || index + 1}`} danger disabled={busy}
          onClick={() => setHeaders(current => current.filter(item => item.key !== header.key))} />
      </div>)}
      <ProductButton styleType="secondary" disabled={busy || headers.length >= 10} onClick={() => {
        const key = `new-${++nextHeader.current}`;
        setHeaders(current => [...current, { key, name: '', value: '', saved: false }]);
      }}>Add header</ProductButton>
    </fieldset>}
    <div className="product-actions">
      <ProductButton styleType="secondary" onClick={onCancel} disabled={busy}>Cancel</ProductButton>
      <ProductButton type="submit" disabled={busy}>{busy ? 'Saving…' : destination ? 'Save destination' : 'Connect destination'}</ProductButton>
    </div>
  </form>;
}

function readTelegramSetup(key) {
  try {
    const pending = JSON.parse(window.sessionStorage.getItem(key));
    if (typeof pending?.proofId === 'string' && (pending.destinationId === null || typeof pending.destinationId === 'string')) {
      return { proofId: pending.proofId, destinationId: pending.destinationId };
    }
  } catch {
    // Setup still works in memory when browser storage is unavailable.
  }
  return null;
}

export default function FormIntegrations({ form, session, onSummaryChanged }) {
  const toast = useToast();
  const path = `/forms/${encodeURIComponent(form.id)}/integrations`;
  const sheetPath = `/forms/${encodeURIComponent(form.id)}/google-sheets`;
  const telegramStorageKey = `forms4web:telegram:${session.user.id}:${session.workspace.id}:${form.id}`;
  const { data: loaded, error, loading, reload: reloadIntegrations } = useProductResource(path);
  const sheetResource = useProductResource(sheetPath);
  const action = useProductAction(toast.error);
  const [query, setQuery] = useSearchParams();
  const [saved, setSaved] = useState(null);
  const [savedSheets, setSavedSheets] = useState(null);
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);
  const [telegramSetup, setTelegramSetup] = useState(null);
  const [pendingTelegram, setPendingTelegram] = useState(() => readTelegramSetup(telegramStorageKey));
  const [requesting, setRequesting] = useState(false);
  const picking = query.get('google-sheets') === 'choose';
  const selectedId = selected || (query.has('google-sheets') ? 'google-sheets' : null);
  const data = saved?.path === path ? saved.data : loaded;
  const sheets = {
    ...sheetResource,
    data: savedSheets?.path === sheetPath ? savedSheets.data : sheetResource.data,
    reload() {
      setSavedSheets(null);
      sheetResource.reload();
    },
  };
  const sheetStatus = sheets.data?.connection?.status;
  const canAdd = Boolean(data && data.used < data.limit);
  const isPaid = Boolean(data?.limit);
  const nextDestinationCount = (data?.used ?? 0) + 1;
  const planOffersMoreDestinations = featurePlanOptions('integration-limit', session.workspace, nextDestinationCount)?.suggested;
  const destinations = data?.destinations || [];
  const hasAirtable = destinations.some(item => item.format === existingAirtable.id);
  const managingAirtable = selectedId === existingAirtable.id && hasAirtable;
  const integration = managingAirtable ? existingAirtable : integrations.find(item => item.id === selectedId);
  const providerDestinations = destinations.filter(item => item.format === selectedId);
  const destination = providerDestinations.find(item => item.id === editing);
  const changingChat = providerDestinations.find(item => item.id === telegramSetup?.destinationId);
  const canResumeTelegram = isPaid && data?.managedTelegram && pendingTelegram && (pendingTelegram.destinationId
    ? destinations.some(item => item.id === pendingTelegram.destinationId && item.managed)
    : canAdd);

  function telegramConnectionPath(destinationId) {
    const target = destinationId ? `/${encodeURIComponent(destinationId)}` : '';
    return `${path}${target}/telegram/connection`;
  }

  function rememberTelegramSetup(pending) {
    setPendingTelegram(pending);
    try {
      if (pending) window.sessionStorage.setItem(telegramStorageKey, JSON.stringify(pending));
      else window.sessionStorage.removeItem(telegramStorageKey);
    } catch {
      // Keep the in-memory proof available in the current view.
    }
  }

  function reload() {
    setSaved(null);
    reloadIntegrations();
    onSummaryChanged();
  }

  function applySavedIntegrations(data) {
    setSaved({ path, data });
    onSummaryChanged();
  }

  function edit(id) {
    setEditing(id);
    setTelegramSetup(null);
  }

  function openIntegration(id, connected, resume) {
    const directSetup = canAdd && !connected && id !== 'google-sheets' && !(id === 'telegram' && data.managedTelegram);
    edit(directSetup ? 'new' : null);
    setSelected(id);
    if (resume) {
      setTelegramSetup(pendingTelegram);
      checkTelegramConnection(pendingTelegram);
    }
  }

  function close() {
    edit(null);
    setSelected(null);
    if (query.has('google-sheets')) setQuery(current => {
      const next = new URLSearchParams(current);
      next.delete('google-sheets');
      return next;
    }, { replace: true });
  }

  function endPicking(result) {
    setSelected(null);
    setQuery(current => {
      const next = new URLSearchParams(current);
      if (result) next.set('google-sheets', result);
      else next.delete('google-sheets');
      return next;
    }, { replace: true });
    sheets.reload();
    reload();
  }

  function save(body) {
    void action.run(async () => {
      const next = await productApi(destination ? `${path}/${encodeURIComponent(destination.id)}` : path, { method: destination ? 'PATCH' : 'POST', body });
      applySavedIntegrations(next);
      setEditing(null);
      toast.success(destination ? 'Destination updated.' : 'Destination connected.');
    });
  }

  function startTelegramConnection(destinationId = null) {
    edit(null);
    setTelegramSetup({ destinationId });
    void action.run(async () => {
      const proof = await productApi(telegramConnectionPath(destinationId), { method: 'POST' });
      setTelegramSetup({ destinationId, ...proof });
      rememberTelegramSetup({ destinationId, proofId: proof.proofId });
    });
  }

  function checkTelegramConnection(setup) {
    void action.run(async () => {
      const { destinationId, proofId } = setup;
      try {
        const status = await productApi(`${telegramConnectionPath(destinationId)}/${encodeURIComponent(proofId)}`);
        setTelegramSetup({ ...setup, ...status });
        if (!status.chat && setup.privateLink) toast.info('Waiting for Telegram. Open a link and start the bot in your chosen chat.');
      } catch (failure) {
        if (failure.status === 404) {
          setTelegramSetup({ destinationId });
          if (pendingTelegram?.proofId === proofId) rememberTelegramSetup(null);
        }
        throw failure;
      }
    });
  }

  function cancelTelegramConnection() {
    if (telegramSetup.proofId && pendingTelegram?.proofId === telegramSetup.proofId) rememberTelegramSetup(null);
    edit(null);
  }

  function connectTelegramChat() {
    void action.run(async () => {
      const next = await productApi(`${telegramConnectionPath(telegramSetup.destinationId)}/${encodeURIComponent(telegramSetup.proofId)}`, { method: 'POST' });
      applySavedIntegrations(next);
      rememberTelegramSetup(null);
      edit(null);
      toast.success(telegramSetup.destinationId ? 'Telegram chat updated.' : 'Telegram destination connected.');
    });
  }

  function disconnect(item) {
    return action.run(async () => {
      const next = await productApi(`${path}/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      applySavedIntegrations(next);
      if (pendingTelegram?.destinationId === item.id) rememberTelegramSetup(null);
      if (managingAirtable && !next.destinations.some(destination => destination.format === existingAirtable.id)) close();
      else if (editing === item.id || telegramSetup?.destinationId === item.id) edit(null);
      toast.success('Destination disconnected.');
    });
  }

  function setDelivery(item, enabled) {
    const sheet = item === null;
    void action.run(async () => {
      if (sheet) {
        const next = await productApi(sheetPath, { method: 'PATCH', body: { enabled } });
        setSavedSheets({ path: sheetPath, data: next });
        onSummaryChanged();
        toast.success(next.connection?.status === 'paused' ? 'Google Sheets delivery paused.' : 'Google Sheets delivery resumed.');
        return;
      }
      const next = await productApi(`${path}/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { enabled } });
      applySavedIntegrations(next);
      const active = next.destinations.some(destination => destination.id === item.id && destination.active);
      if (!enabled) toast.success('Delivery paused.');
      else if (active) toast.success('Delivery resumed.');
      else if (item.available === false) toast.info('Delivery enabled. The Telegram bot is currently unavailable.');
      else toast.info('Delivery enabled. This destination is outside the current plan limit.');
    });
  }

  function connectionState(id, connected) {
    if (id === 'telegram' && canResumeTelegram) return 'Setup pending';
    if (id === 'google-sheets') {
      const connection = sheets.data?.connection;
      if (!connection && !sheets.data?.pending) return null;
      if (!isPaid) return 'Paused by plan';
      if (!sheets.data.configured) return 'Unavailable';
      if (connection?.status === 'paused') return 'Paused';
      if (connection?.status === 'needs_reconnect') return 'Reconnect needed';
      return connection ? 'Configured' : 'Setup pending';
    }
    if (connected.some(item => item.active)) return 'Configured';
    if (connected.some(item => item.enabled && item.available !== false)) return 'Paused by plan';
    if (connected.some(item => item.enabled)) return 'Bot unavailable';
    return connected.length ? 'Paused' : null;
  }

  return <section className="form-delivery-section" aria-label="Integrations">
    {picking && <GooglePickerSettings form={form} resource={sheets} onDone={endPicking} />}
    {loading && <ProductLoading label="Loading integrations…" />}
    <ProductNotice error={error} />
    {error && <div className="product-actions"><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></div>}
    {data && <div className="form-integration-grid">
      {integrations.map(({ id, name, logo, description, guide }) => {
        const matching = destinations.filter(item => item.format === id);
        const connected = connectionState(id, matching);
        const resume = id === 'telegram' && canResumeTelegram;
        const single = matching.length === 1 ? matching[0] : null;
        const canToggle = isPaid && (id === 'google-sheets'
          ? sheets.data?.available && (sheetStatus === 'active' || sheetStatus === 'paused')
          : Boolean(single));
        const delivery = canToggle ? {
          name: single?.name ?? name,
          enabled: single?.enabled ?? (sheetStatus === 'active'),
          onChange: enabled => setDelivery(single, enabled),
        } : null;
        const upgradeToResume = connected === 'Paused by plan' && !isPaid;
        return <article className={`product-panel form-integration-card${upgradeToResume ? ' product-upgrade-anchor' : ''}`} key={id}>
          {upgradeToResume && <UpgradeBadge />}
          <div className="form-integration-card-top">
            {logo ? <span className="form-feature-icon form-integration-logo"><img src={`/integration-icons/${logo}`} width="26" height="26" alt="" /></span>
              : <span className="form-feature-icon" data-color="gold"><Webhook size={23} aria-hidden="true" /></span>}
            {connected && <span className="product-pill" data-state={connected === 'Configured' ? 'good' : undefined}>{connected}</span>}
          </div>
          <h3>{name}</h3>
          <p>{description}</p>
          <div className="product-actions">
            <IntegrationCardControl id={id} name={name} description={description} paid={isPaid} connected={connected}
              resume={resume} busy={action.busy} delivery={delivery} workspace={session.workspace} onOpen={() => openIntegration(id, connected, resume)} />
            <Link className="form-feature-guide" to={guide}>Guide <ArrowUpRight size={14} aria-hidden="true" /></Link>
          </div>
        </article>;
      })}
    </div>}
    {hasAirtable && <div className="product-actions form-existing-integrations">
      <ProductButton styleType="text" aria-haspopup="dialog" onClick={() => setSelected(existingAirtable.id)}>Manage existing destinations</ProductButton>
    </div>}
    {data?.signingSecret && <section className="product-panel form-signing-panel">
      <details className="product-webhook-secret"><summary>Webhook signing secret</summary><p>Use this secret to verify signed JSON events on your server.</p><div className="product-access-key"><code>{data.signingSecret}</code><ProductCopy value={data.signingSecret} label="Copy signing secret" /></div></details>
    </section>}
    <section className="product-panel form-integration-request">
      <div><h3>Missing a tool?</h3><p>Request a destination you’d like to use with this form.</p></div>
      <ProductButton styleType="secondary" aria-haspopup="dialog" onClick={() => setRequesting(true)}>Request integration</ProductButton>
    </section>
    {requesting && <IntegrationRequest onClose={() => setRequesting(false)} />}
    {integration && !picking && <WorkspaceDialog key={selectedId} title={integration.name} description={integration.description} size="medium" onClose={close} busy={action.busy}>
      {closeDialog => selectedId === 'google-sheets' ? <GoogleSheetsSettings form={form} workspace={session.workspace} paid={isPaid} canConnect={canAdd}
        onChanged={() => { edit(null); reload(); }} resource={sheets}
        delivery={{ busy: action.busy, onChange: enabled => setDelivery(null, enabled) }} /> : <>
        {loading && <ProductLoading label="Updating destinations…" />}
        {providerDestinations.map(item => <section className="product-integration-row" key={item.id}>
          <h3>{item.name}</h3>
          <p>{item.managed ? `Forms4Web bot · ${item.chatType === 'private' ? 'Private chat' : 'Group'} · ${item.chatTitle}` : item.hostname}
            {item.format === 'json' && ` · ${item.payloadFormat === 'fields' ? 'Form fields' : 'Event details'}`}
            {!item.enabled ? ' · Delivery paused' : item.available === false ? ' · Bot unavailable' : !item.active && ' · Paused by current plan'}</p>
          <div className="product-actions">
            {isPaid && <>
              <IntegrationDeliverySwitch name={item.name} enabled={item.enabled} disabled={action.busy} onChange={enabled => setDelivery(item, enabled)} />
              <ProductIconButton icon={Pencil} label={`Edit ${item.name}`} onClick={() => edit(item.id)} disabled={action.busy} />
              {item.managed && data.managedTelegram && <ProductButton styleType="secondary" aria-label={`Change chat for ${item.name}`}
                onClick={() => startTelegramConnection(item.id)} disabled={action.busy}>Change chat</ProductButton>}
            </>}
            <ProductConfirm title={`Disconnect ${item.name}?`} description="Forms4Web will stop sending new submissions to this destination."
              confirmText={`Disconnect ${item.name}`} triggerIcon={Unplug} onConfirm={() => disconnect(item)} busy={action.busy} />
          </div>
          <IntegrationTest path={`${path}/${encodeURIComponent(item.id)}/tests`} destination={item} disabled={action.busy} />
        </section>)}
        {((editing === 'new' && canAdd) || destination) && <IntegrationEditor key={editing} integration={integration} destination={destination}
          customHeaders={data?.customHeaders} onSave={save} busy={action.busy} focusEndpoint={!providerDestinations.length}
          onCancel={!providerDestinations.length && !(selectedId === 'telegram' && data.managedTelegram) ? closeDialog : () => edit(null)} />}
        {telegramSetup && <section className="product-integration-row" aria-label={telegramSetup.destinationId ? 'Change Telegram chat' : 'Connect the Forms4Web bot'}>
          {changingChat && <h3>Change chat for {changingChat.name}</h3>}
          {telegramSetup.chat ? <p>Use {telegramSetup.chat.title} ({telegramSetup.chat.type === 'private' ? 'private chat' : 'group'}) for this destination?</p>
            : telegramSetup.privateLink ? <>
              <p>Open Telegram and start the bot in your chosen chat. Return here to check the connection. These links expire in 10 minutes.</p>
              <div className="product-actions">
                <a className="product-button product-button-secondary" href={telegramSetup.privateLink} target="_blank" rel="noreferrer">Open private chat <ArrowUpRight size={14} aria-hidden="true" /></a>
                <a className="product-button product-button-secondary" href={telegramSetup.groupLink} target="_blank" rel="noreferrer">Choose a group <ArrowUpRight size={14} aria-hidden="true" /></a>
              </div>
            </> : telegramSetup.proofId && !action.busy && <p>If you already opened Telegram, start the bot there and check the connection. Otherwise, generate new links.</p>}
          <div className="product-actions">
            <ProductButton styleType="secondary" onClick={cancelTelegramConnection} disabled={action.busy}>Cancel</ProductButton>
            {telegramSetup.chat ? <ProductButton onClick={connectTelegramChat} disabled={action.busy}>{telegramSetup.destinationId ? 'Save new chat' : 'Connect this chat'}</ProductButton>
              : telegramSetup.proofId && <ProductButton onClick={() => checkTelegramConnection(telegramSetup)} disabled={action.busy}>{action.busy ? 'Checking…' : 'Check connection'}</ProductButton>}
            <ProductButton styleType="text" onClick={() => startTelegramConnection(telegramSetup.destinationId)} disabled={action.busy}>Generate new links</ProductButton>
          </div>
        </section>}
        {!managingAirtable && !editing && !telegramSetup && canAdd && <div className="product-actions">
          {selectedId === 'telegram' && data.managedTelegram ? <>
            <ProductButton onClick={() => startTelegramConnection()} disabled={action.busy}>Connect Forms4Web bot</ProductButton>
            <ProductButton styleType="secondary" onClick={() => edit('new')}>Use your own bot</ProductButton>
          </> : <ProductButton onClick={() => edit('new')}>Add destination</ProductButton>}
        </div>}
        {isPaid && !canAdd && !loading && <p className="product-inline-note">This form has reached its integration limit. Disconnect a destination to free a slot.</p>}
        {isPaid && !canAdd && !loading && planOffersMoreDestinations && <div className="product-actions">
          <UpgradeFeatureButton feature="integration-limit" workspace={session.workspace} minimum={nextDestinationCount}>Compare destination limits</UpgradeFeatureButton>
        </div>}
        {!isPaid && data && <div className="product-actions"><UpgradeFeatureButton feature={selectedId === 'json' ? 'webhooks' : selectedId}
          workspace={session.workspace} title={integration.name} description={integration.description}>Compare plans</UpgradeFeatureButton></div>}
      </>}
    </WorkspaceDialog>}
  </section>;
}
