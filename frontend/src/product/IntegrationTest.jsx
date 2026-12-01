import { useEffect, useRef, useState } from 'react';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductLoading, ProductNotice } from './components';
import { useToast } from './Toast';

const testFailures = {
  skipped: 'The destination changed or became unavailable before the test could be sent.',
  canceled: 'The test stopped before delivery. Check the destination settings and try again.',
};

const testRemedies = {
  json: 'Check that your endpoint accepts the selected JSON format and responds promptly with a 2xx status.',
  telegram: 'Check that the bot can send messages to the selected chat.',
  notion: 'Check the saved token and confirm the connection has Insert content access to the database.',
  airtable: 'Check that the token can write records and that the mapped columns are editable. If Airtable is rate limiting requests, try again shortly.',
  'google-sheets': 'Check the connected tab for a sample row before trying again. Reopen the connection settings if Google requires authorization.',
};

function testFailure(result, format) {
  if (result?.status !== 'failed') return testFailures[result?.status];
  const reason = result.timedOut ? 'The destination timed out.'
    : result.httpStatus ? `The destination returned HTTP ${result.httpStatus}.` : 'The test was not confirmed.';
  const remedy = testRemedies[format] ?? 'Check that the webhook is still active and can post to the selected channel.';
  return `${reason} ${remedy}`;
}

function testHint({ payloadFormat, format }) {
  if (payloadFormat === 'fields') return <>Sends signed sample fields with <code>forms4webTest</code> set to true.</>;
  if (format === 'json') return <>Sends a signed <code>webhook.test</code> event with sample data.</>;
  if (format === 'google-sheets') return <>Adds a sample row with a <code>forms4web-test</code> submission ID.</>;
  if (format === 'notion') return 'Creates a test page in your Notion database.';
  if (format === 'airtable') return 'Creates a sample record in your Airtable table.';
  return 'Posts a test notification with sample data.';
}

export default function IntegrationTest({ path, destination, disabled, workspaceId }) {
  const toast = useToast();
  const [testId, setTestId] = useState(null);
  const [pending, setPending] = useState(false);
  const action = useProductAction(toast.error);
  const query = workspaceId ? `?${new URLSearchParams({ workspace: workspaceId })}` : '';
  const { data, error, reload } = useProductResource(testId ? `${path}/${encodeURIComponent(testId)}${query}` : null, undefined, pending ? 2000 : 0);
  const status = data?.status;
  const failure = testFailure(data, destination.format);
  const announcedTest = useRef(null);

  useEffect(() => {
    if (error || (status && status !== 'queued')) setPending(false);
  }, [error, status]);

  useEffect(() => {
    if (!testId || announcedTest.current === testId || (!failure && status !== 'delivered')) return;
    announcedTest.current = testId;
    if (failure) toast.error(failure);
    else if (destination.format === 'google-sheets') toast.success('Google Sheets added the sample row.');
    else toast.success(data.httpStatus ? `The destination accepted the test (HTTP ${data.httpStatus}).` : 'The destination accepted the test.');
  }, [data, destination.format, failure, status, testId, toast]);

  function send() {
    void action.run(async () => {
      const test = await productApi(`${path}${query}`, { method: 'POST' });
      setTestId(test.id);
      setPending(true);
    });
  }

  if (!destination.active && !testId) return null;
  return <div className="product-webhook-test">
    {destination.active && <div className="product-actions">
      <ProductButton styleType="secondary" aria-label={`Send test to ${destination.name}`} onClick={send} disabled={disabled || action.busy || pending}>Send test</ProductButton>
      <span className="product-field-hint">{testHint(destination)}</span>
    </div>}
    {pending && !error && (!status || status === 'queued') && <ProductLoading label="Waiting for the test result…" />}
    <ProductNotice error={error} />
    {error && <ProductButton styleType="text" onClick={() => { reload(); setPending(true); }}>Check test status</ProductButton>}
  </div>;
}
