import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductConfirm, ProductLoading, ProductNotice, productDate } from './components';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';

export default function GoogleSheetsSettings({ form, canConnect, onChanged, resource, paid }) {
  const endpoint = `/forms/${form.id}/google-sheets`;
  const { data, error, loading, reload } = resource;
  const { busy, error: actionError, run } = useProductAction();
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useSearchParams();
  const result = query.get('google-sheets');
  const connection = data?.connection;
  const needsReconnect = connection?.status === 'needs_reconnect';
  const paused = connection?.status === 'paused';

  function authorize(destination = 'new') {
    void run(async () => {
      const { url } = await productApi(`${endpoint}/authorize`, { method: 'POST', body: { destination } });
      window.location.assign(url);
    });
  }

  function resumeSelection() {
    setQuery(current => {
      const next = new URLSearchParams(current);
      next.set('google-sheets', 'choose');
      return next;
    }, { replace: true });
  }

  function disconnect() {
    setNotice('');
    return run(async () => {
      await productApi(endpoint, { method: 'DELETE' });
      setQuery(current => {
        const next = new URLSearchParams(current);
        next.delete('google-sheets');
        return next;
      }, { replace: true });
      reload();
      onChanged();
    });
  }

  function setDelivery(enabled) {
    setNotice('');
    void run(async () => {
      const next = await productApi(endpoint, { method: 'PATCH', body: { enabled } });
      setNotice(next.connection?.status === 'paused' ? 'Google Sheets delivery paused.' : 'Google Sheets delivery resumed.');
      reload();
    });
  }

  return (
    <section className="form-google-sheets-settings" aria-label="Google Sheets connection settings">
      {loading && <ProductLoading label="Checking Google Sheets…" />}
      <ProductNotice error={error || actionError}>{notice}</ProductNotice>
      {result === 'failed' && <ProductNotice error={new Error('Google could not finish connecting the spreadsheet. Try again from this panel.')} />}
      {result === 'expired' && <ProductNotice error={new Error('Google authorization expired. Start again from this panel.')} />}
      {result === 'cancelled' && <p>Google authorization was canceled.</p>}
      {result === 'connected' && connection && !needsReconnect && !paused && !notice && <ProductNotice>Google Sheets is connected.</ProductNotice>}
      {data && <>
        {connection ? <>
          <p><a href={connection.url} target="_blank" rel="noreferrer">Open connected spreadsheet</a> · {connection.tabName}</p>
          {connection.lastDeliveredAt && <p>Last row delivered {productDate(connection.lastDeliveredAt)}.</p>}
          {needsReconnect && <p>Reconnect with the Google account that owns the spreadsheet.</p>}
          {paused && !notice && <p>Delivery is paused. Resume to send new submissions to this tab.</p>}
          {!data.available && <p>{data.configured ? 'Sheet delivery requires a paid plan.' : 'Google Sheets is disabled on this deployment.'}</p>}
          <div className="product-actions">
            {!needsReconnect && data.available && <label className="form-settings-switch form-integration-switch">
              <input type="checkbox" role="switch" aria-label="Send submissions to Google Sheets" checked={!paused}
                disabled={busy} onChange={event => setDelivery(event.target.checked)} />
              <span>Send new submissions</span>
            </label>}
            {needsReconnect && data.available && <ProductButton onClick={() => authorize()} disabled={busy}>Reconnect Google Sheets</ProductButton>}
            {data.available && data.pickerAvailable && !data.selectionPending && <ProductButton styleType="secondary" onClick={() => authorize('existing')} disabled={busy}>Change spreadsheet</ProductButton>}
            {data.available && data.selectionPending && <ProductButton styleType="secondary" onClick={resumeSelection} disabled={busy}>Resume spreadsheet selection</ProductButton>}
            <ProductConfirm title="Disconnect Google Sheets?" description="Disconnecting stops delivery of future submissions to this spreadsheet." confirmText="Disconnect" onConfirm={disconnect} error={actionError} busy={busy} />
          </div>
        </> : <>
          <p>Copy each new response to a tab in Google Sheets, with a column for each form field.</p>
          <div className="product-actions">
            {data.pending && <ProductButton styleType="secondary" onClick={disconnect} disabled={busy}>Cancel pending setup</ProductButton>}
            {data.available && canConnect && <ProductButton onClick={() => authorize()} disabled={busy}>Create a new spreadsheet</ProductButton>}
            {data.available && canConnect && data.pickerAvailable && <ProductButton styleType="secondary" onClick={() => authorize('existing')} disabled={busy}>Choose an existing spreadsheet</ProductButton>}
            {data.available && data.selectionPending && <ProductButton styleType="secondary" onClick={resumeSelection} disabled={busy}>Resume spreadsheet selection</ProductButton>}
            {!paid && <UpgradeFeatureButton feature="google-sheets">Unlock Google Sheets</UpgradeFeatureButton>}
            <Link to="/integrations/google-sheets">Setup guide</Link>
          </div>
          {!data.configured && <p>Google Sheets is disabled on this deployment.</p>}
          {data.pending && <p>Google authorization is pending.</p>}
          {data.available && !canConnect && !data.pending && <p>Disconnect an integration to free a slot for Google Sheets.</p>}
        </>}
      </>}
    </section>
  );
}
