import { Unplug } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductButton, ProductConfirm, ProductLoading, ProductNotice, useProductDate } from './components';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import IntegrationDeliverySwitch from './IntegrationDeliverySwitch';
import IntegrationTest from './IntegrationTest';
import { useToast } from './Toast';

export default function GoogleSheetsSettings({ form, workspace, canConnect, onChanged, resource, paid, delivery }) {
  const toast = useToast();
  const productDate = useProductDate();
  const endpoint = `/forms/${form.id}/google-sheets`;
  const { data, error, loading, reload } = resource;
  const { busy: settingUp, run } = useProductAction(toast.error);
  const busy = settingUp || delivery.busy;
  const [query, setQuery] = useSearchParams();
  const result = query.get('google-sheets');
  const connection = data?.connection;
  const needsReconnect = connection?.status === 'needs_reconnect';
  const paused = connection?.status === 'paused';
  const announcedResult = useRef(null);

  useEffect(() => {
    if (result === 'connected' && !connection) return;
    if (announcedResult.current === result) return;
    announcedResult.current = result;
    if (result === 'connected' && !needsReconnect) toast.success('Google Sheets is connected.');
    if (result === 'failed') toast.error('Google could not finish connecting the spreadsheet. Try again from this panel.');
    if (result === 'expired') toast.error('Google authorization expired. Start again from this panel.');
    if (result === 'cancelled') toast.info('Google authorization was canceled.');
  }, [connection, needsReconnect, result, toast]);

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
    return run(async () => {
      await productApi(endpoint, { method: 'DELETE' });
      setQuery(current => {
        const next = new URLSearchParams(current);
        next.delete('google-sheets');
        return next;
      }, { replace: true });
      reload();
      onChanged();
      toast.success(connection ? 'Google Sheets disconnected.' : 'Google Sheets setup canceled.');
    });
  }

  return (
    <section className="form-google-sheets-settings" aria-label="Google Sheets connection settings">
      {loading && <ProductLoading label="Checking Google Sheets…" />}
      <ProductNotice error={error} />
      {data && <>
        {connection ? <>
          <p><a href={connection.url} target="_blank" rel="noreferrer">Open connected spreadsheet</a> · {connection.tabName}</p>
          {connection.lastDeliveredAt && <p>Last row delivered {productDate(connection.lastDeliveredAt)}.</p>}
          {needsReconnect && <p>Reconnect with the Google account that owns the spreadsheet.</p>}
          {paused && <p>Delivery is paused. Resume to send new submissions to this tab.</p>}
          {!data.available && <p>{data.configured ? 'Sheet delivery requires a paid plan.' : 'Google Sheets is disabled on this deployment.'}</p>}
          <div className="product-actions">
            {!needsReconnect && data.available && <IntegrationDeliverySwitch name="Google Sheets" enabled={!paused} disabled={busy} onChange={delivery.onChange} />}
            {needsReconnect && data.available && <ProductButton onClick={() => authorize()} disabled={busy}>Reconnect Google Sheets</ProductButton>}
            {data.available && data.pickerAvailable && !data.selectionPending && <ProductButton styleType="secondary" onClick={() => authorize('existing')} disabled={busy}>Change spreadsheet</ProductButton>}
            {data.available && data.selectionPending && <ProductButton styleType="secondary" onClick={resumeSelection} disabled={busy}>Resume spreadsheet selection</ProductButton>}
            {!paid && data.configured && <UpgradeFeatureButton feature="google-sheets" workspace={workspace}>Resume sheet delivery</UpgradeFeatureButton>}
            <ProductConfirm title="Disconnect Google Sheets?" description="Disconnecting stops delivery of future submissions to this spreadsheet."
              confirmText="Disconnect" triggerIcon={Unplug} triggerLabel="Disconnect Google Sheets" onConfirm={disconnect} busy={busy} />
          </div>
          <IntegrationTest path={`${endpoint}/tests`} workspaceId={workspace.id} disabled={busy}
            destination={{ name: 'Google Sheets', format: 'google-sheets', active: data.available && connection.status === 'active' }} />
        </> : <>
          <p>Copy each new response to a tab in Google Sheets, with a column for each form field.</p>
          <div className="product-actions">
            {data.pending && <ProductButton styleType="secondary" onClick={disconnect} disabled={busy}>Cancel pending setup</ProductButton>}
            {data.available && canConnect && <ProductButton onClick={() => authorize()} disabled={busy}>Create a new spreadsheet</ProductButton>}
            {data.available && canConnect && data.pickerAvailable && <ProductButton styleType="secondary" onClick={() => authorize('existing')} disabled={busy}>Choose an existing spreadsheet</ProductButton>}
            {data.available && data.selectionPending && <ProductButton styleType="secondary" onClick={resumeSelection} disabled={busy}>Resume spreadsheet selection</ProductButton>}
            {!paid && <UpgradeFeatureButton feature="google-sheets" workspace={workspace}>Unlock Google Sheets</UpgradeFeatureButton>}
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
