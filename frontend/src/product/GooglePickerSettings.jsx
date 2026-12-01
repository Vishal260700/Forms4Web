import { useState } from 'react';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductLoading, ProductNotice } from './components';
import { useToast } from './Toast';

let pickerLoad;

function loadPicker() {
  if (window.google?.picker) return Promise.resolve(window.google.picker);
  if (pickerLoad) return pickerLoad;

  pickerLoad = new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Google Drive took too long to load. Try again.')), 12000);
    function fail() {
      window.clearTimeout(timeout);
      reject(new Error('Google Drive could not load. Try again.'));
    }
    function loadModule() {
      window.gapi?.load('picker', {
        callback: () => { window.clearTimeout(timeout); resolve(window.google.picker); },
        onerror: fail,
      });
    }
    if (window.gapi) {
      loadModule();
    } else {
      const script = document.createElement('script');
      script.src = 'https://apis.google.com/js/api.js';
      script.async = true;
      script.onload = loadModule;
      script.onerror = () => { script.remove(); fail(); };
      document.head.append(script);
    }
  }).catch(error => {
    pickerLoad = undefined;
    throw error;
  });
  return pickerLoad;
}

async function chooseSpreadsheet(credentials) {
  const api = await loadPicker();
  const view = new api.DocsView(api.ViewId.SPREADSHEETS);
  view.setMode(api.DocsViewMode.LIST);
  view.setMimeTypes('application/vnd.google-apps.spreadsheet');

  return new Promise(resolve => {
    const picker = new api.PickerBuilder()
      .addView(view)
      .setTitle('Select a spreadsheet')
      .setDeveloperKey(credentials.developerKey)
      .setAppId(credentials.appId)
      .setOAuthToken(credentials.accessToken)
      .setOrigin(window.location.origin)
      .setCallback(result => {
        const action = result[api.Response.ACTION];
        if (action !== api.Action.PICKED && action !== api.Action.CANCEL) return;
        const file = action === api.Action.PICKED ? result[api.Response.DOCUMENTS]?.[0] : null;
        picker.dispose();
        resolve(file?.[api.Document.ID] ? { id: file[api.Document.ID], name: file[api.Document.NAME] } : null);
      })
      .build();
    picker.setVisible(true);
  });
}

export default function GooglePickerSettings({ form, resource, onDone }) {
  const toast = useToast();
  const [spreadsheet, setSpreadsheet] = useState(null);
  const [target, setTarget] = useState('new');
  const action = useProductAction(toast.error);
  const path = `/forms/${encodeURIComponent(form.id)}/google-sheets`;
  const { data, error, loading, reload } = resource;

  function choose() {
    void action.run(async () => {
      const credentials = await productApi(`${path}/picker-token`, { method: 'POST' });
      const selected = await chooseSpreadsheet(credentials);
      if (!selected) return;
      const { tabs } = await productApi(`${path}/picker-tabs`, { method: 'POST', body: { spreadsheetId: selected.id } });
      const defaultTab = tabs.find(tab => tab.current) ?? tabs.find(tab => tab.title === 'Sheet1');
      setSpreadsheet({ ...selected, tabs });
      setTarget(defaultTab ? `sheet-${defaultTab.sheetId}` : 'new');
    });
  }

  function connect(event) {
    event.preventDefault();
    const destination = target === 'new'
      ? { tabName: new FormData(event.currentTarget).get('tabName') }
      : { sheetId: Number(target.slice('sheet-'.length)) };
    void action.run(async () => {
      await productApi(`${path}/selection`, { method: 'POST', body: { spreadsheetId: spreadsheet.id, ...destination } });
      onDone('connected');
    });
  }

  function cancel() {
    if (!data?.selectionPending) {
      onDone(null);
      return;
    }
    void action.run(async () => {
      await productApi(`${path}/selection`, { method: 'DELETE' });
      onDone(null);
      toast.info('Spreadsheet selection canceled.');
    });
  }

  const currentTabSelected = spreadsheet?.tabs.some(tab => tab.current && target === `sheet-${tab.sheetId}`);

  return <section className="product-panel" aria-labelledby="google-picker-title">
    <h2 id="google-picker-title">Choose a Google spreadsheet</h2>
    <p>Choose a new or existing tab for future submissions. New responses go below the existing rows.</p>
    <ProductNotice error={error} />
    {loading && <ProductLoading label="Checking your Google authorization…" />}
    {error && <div className="product-actions"><ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton></div>}
    {data && (!data.available || !data.selectionPending) && <p className="product-inline-note">Start a new connection from Google Sheets to choose a spreadsheet.</p>}
    {data?.available && data.selectionPending && <form className="product-fields" onSubmit={connect}>
      <div className="form-integration-request">
        <div><h3>Spreadsheet</h3><p>{spreadsheet?.name || (spreadsheet ? 'Spreadsheet selected' : 'Choose a spreadsheet you can edit.')}</p></div>
        <ProductButton styleType="secondary" onClick={choose} disabled={action.busy} aria-haspopup="dialog">{spreadsheet ? 'Choose another spreadsheet' : 'Select from Google Drive'}</ProductButton>
      </div>
      {spreadsheet && <>
        <label>Destination tab
          <SelectField value={target} onValueChange={setTarget} disabled={action.busy} options={[
            { value: 'new', label: 'Create a new tab' },
            ...spreadsheet.tabs.map(tab => ({ value: `sheet-${tab.sheetId}`, label: tab.current ? `${tab.title} (current)` : tab.title })),
          ]} />
        </label>
        {target === 'new'
          ? <label>New tab name<input name="tabName" maxLength={90} required defaultValue="Form submissions" /></label>
          : <p className="product-inline-note">{currentTabSelected
            ? 'Reconnect this tab to refresh Google authorization and keep your existing column mapping and queued deliveries.'
            : 'Use an empty tab or a tab with unique text headings in row 1 and all data under those headings.'}</p>}
      </>}
      <div className="product-actions">
        <ProductButton styleType="secondary" onClick={cancel} disabled={action.busy}>Cancel</ProductButton>
        {spreadsheet && <ProductButton type="submit" disabled={action.busy}>{currentTabSelected ? 'Reconnect tab' : 'Connect spreadsheet'}</ProductButton>}
      </div>
    </form>}
    {data && (!data.available || !data.selectionPending) && <div className="product-actions"><ProductButton styleType="secondary" onClick={cancel}>Back to integrations</ProductButton></div>}
  </section>;
}
