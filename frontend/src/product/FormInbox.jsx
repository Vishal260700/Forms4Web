import { ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, Columns3, Copy, Download, Eye, GripVertical, Inbox, ListFilter, RefreshCw, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { workspaceBillingPath } from './billing-workspace';
import { ProductButton, ProductConfirm, ProductEmpty, ProductIconButton, ProductLink, ProductLoading, ProductNotice, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { FilePreview } from './WorkspaceFiles';
import { useInboxSelection } from './useInboxSelection';
import './form-inbox.css';

const folders = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'spam', label: 'Spam' },
];
const deliveryLabels = {
  delivered: 'Delivered',
  sent: 'Delivered',
  pending: 'Pending',
  queued: 'Queued',
  failed: 'Delivery failed',
  partial: 'Some addresses rejected',
  canceled: 'Delivery canceled',
  captured: 'Local outbox',
  outbox: 'Local outbox',
  skipped: 'Email skipped',
  quarantined: 'Quarantined',
  restored: 'Restored',
};
const destinations = { 'submission-email': 'Notification email', autoresponse: 'Automatic reply', webhook: 'Webhook', 'google-sheets': 'Google Sheets' };
const deliveryPhases = { sending: 'Sending', retrying: 'Retry scheduled', finalizing: 'Finalizing' };
const unfinishedDelivery = new Set(['queued', 'pending']);
const historyOptions = ['7', '30', '90', '365'];
const deliveryOptions = ['queued', 'delivered', 'failed', 'canceled', 'quarantined', 'restored'];
const submittedColumn = { id: 'meta:created_at', label: 'Submitted' };
const deliveryColumn = { id: 'meta:delivery_status', label: 'Delivery status' };
const detailsColumn = 'row:details';
const checkboxColumnWidth = 46;
const dataColumnOffset = 1;
const minimumColumnWidth = 64;
const maximumColumnWidth = 1600;
const maxCsvColumns = 202;
const cellOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function FolderTabs({ folder, baseId, spamStatus, onChange }) {
  const [focused, setFocused] = useState(null);

  function moveFocus(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = event.currentTarget.parentElement.children;
    const direction = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    const next = {
      ArrowLeft: (index - direction + tabs.length) % tabs.length,
      ArrowRight: (index + direction + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    tabs[next].focus();
  }

  return <div className="inbox-folders" role="tablist" aria-label="Submission folders" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
  }}>
    {folders.map(({ id, label }, index) => {
      const total = id === 'spam' ? spamStatus?.total ?? 0 : 0;
      const hasNew = total > 0 && Boolean(spamStatus.firstNewAt);
      const quantity = total > 0 ? `${total.toLocaleString()} ${total === 1 ? 'submission' : 'submissions'}` : '';
      const tabLabel = quantity ? `${label}, ${quantity}${hasNew ? ', new since you last opened Spam' : ''}` : undefined;
      return <ProductButton key={id} role="tab" id={`${baseId}-${id}-tab`} aria-controls={`${baseId}-${id}-panel`}
        styleType="secondary" aria-label={tabLabel} aria-selected={id === folder} tabIndex={id === (focused ?? folder) ? 0 : -1}
        onFocus={() => setFocused(id)} onKeyDown={event => moveFocus(event, index)} onClick={() => onChange(id)}>
        {label}
        {quantity && <span className="inbox-spam-badge" data-new={hasNew || undefined} aria-hidden="true"
          title={hasNew ? 'New since you last opened Spam' : quantity}>{total.toLocaleString()}</span>}
      </ProductButton>;
    })}
  </div>;
}

function fieldText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function inboxColumns(items) {
  const names = new Set(items.flatMap(item => Object.keys(item.fields ?? {})));
  const sorted = [];
  for (const key of ['name', 'email', 'subject', 'message']) if (names.delete(key)) sorted.push(key);
  return sorted.concat([...names].sort((a, b) => a.localeCompare(b)));
}

function SubmissionSource({ metadata }) {
  const details = [
    ['Page address', metadata.site_url],
    ['IP address', metadata.ip_address],
    ['User agent', metadata.user_agent],
  ].filter(([, value]) => value);
  return <section className="inbox-detail-source" aria-label="Submission source">
    <h3>Submission source</h3>
    <dl>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </section>;
}

function deliveryRefresh(result, error) {
  if (result?.pending) return result.deliveries.some(job => job.phase && job.phase !== 'finalizing') ? 2_000 : 10_000;
  if (error && (!error.status || error.status === 429 || error.status >= 500)) return 10_000;
  return 0;
}

function SubmissionDeliveries({ submission, resource, inSpam }) {
  const productDate = useProductDate();
  const emailStatus = resource.data?.deliveryStatus ?? submission.deliveryStatus;
  const jobs = resource.data?.deliveries ?? submission.deliveries ?? [];
  const showEmail = !inSpam && emailStatus && emailStatus !== 'restored' && !jobs.some(job => job.kind === 'submission-email');
  const items = showEmail ? [{ id: 'email', kind: 'submission-email', status: emailStatus }, ...jobs] : jobs;
  if (!items.length && !resource.error && !resource.loading) return null;

  return <section className="inbox-detail-deliveries" aria-label="Delivery status">
    <h3>Delivery status</h3>
    <div aria-live="polite">
      {resource.data?.pending && <p className="product-field-hint">Updates automatically while delivery is in progress.</p>}
      {items.length > 0 && <ul>
        {items.map(({ id, kind, name, status, phase, attempts, retryAt }) => {
          const label = deliveryPhases[phase] || (status === 'skipped' ? 'Skipped' : deliveryLabels[status] || status);
          return <li key={id}>
            <div><strong>{name || destinations[kind] || kind}</strong>
              {retryAt && <small>Next attempt <time dateTime={retryAt}>{productDate(retryAt)}</time></small>}
            </div>
            <div className="inbox-delivery-result">
              <span className="product-pill" data-state={status === 'delivered' ? 'good' : status === 'failed' || status === 'partial' ? 'bad' : undefined}>{label}</span>
              {attempts > 0 && <small>{attempts.toLocaleString()} {attempts === 1 ? 'attempt' : 'attempts'}</small>}
            </div>
          </li>;
        })}
      </ul>}
    </div>
    {resource.loading && <ProductLoading label="Checking delivery status…" />}
    <ProductNotice error={resource.error} />
    {resource.error && <ProductButton styleType="secondary" onClick={resource.reload}>Retry status check</ProductButton>}
  </section>;
}

function SubmissionDialog({ form, id, workspaceId, canManage, linkedFolder, onFolderResolved, onClose, onChanged, onDeliverySettled }) {
  const toast = useToast();
  const productDate = useProductDate();
  const [preview, setPreview] = useState(null);
  const base = `/forms/${form.id}/submissions/${encodeURIComponent(id)}`;
  const resource = useProductResource(base, workspaceId);
  const detail = resource.data?.submission;
  const status = useProductResource(detail ? `${base}/delivery` : null, workspaceId, deliveryRefresh);
  const action = useProductAction(toast.error);
  const accessLost = [401, 403, 404, 409].includes(status.error?.status);
  const submission = accessLost ? undefined : detail;
  const inSpam = Boolean(status.data ? status.data.spamAt : submission?.spamAt);
  const availableUntil = status.data?.availableUntil === undefined ? submission?.availableUntil : status.data.availableUntil;
  const emailStatus = status.data?.deliveryStatus ?? submission?.deliveryStatus;
  const delivery = deliveryLabels[emailStatus] || 'Received';
  const initialPending = unfinishedDelivery.has(detail?.deliveryStatus) ||
    detail?.deliveries?.some(job => unfinishedDelivery.has(job.status));
  const settled = useRef(false);

  useEffect(() => {
    if (!submission || !linkedFolder) return;
    const actualFolder = inSpam ? 'spam' : 'inbox';
    if (actualFolder !== linkedFolder) onFolderResolved(actualFolder);
  }, [submission, linkedFolder, inSpam, onFolderResolved]);

  useEffect(() => {
    if (settled.current || !status.data || status.data.pending || !detail) return;
    if (initialPending || status.data.deliveryStatus !== detail.deliveryStatus) {
      settled.current = true;
      onDeliverySettled();
    }
  }, [detail, initialPending, onDeliverySettled, status.data]);

  function remove() {
    return action.run(async () => {
      await productApi(base, { method: 'DELETE' });
      onChanged('Submission deleted.');
    });
  }

  function move() {
    void action.run(async () => {
      const result = await productApi(base, { method: 'PATCH', body: { folder: inSpam ? 'inbox' : 'spam' } });
      if (inSpam && result.inDashboardHistory === false) {
        onChanged('Submission restored. It is outside your dashboard history.');
      } else {
        onChanged(inSpam ? 'Submission moved to the inbox.' : 'Submission moved to spam.');
      }
    });
  }

  return <>
    <WorkspaceDialog title="Submission details" size="medium" busy={action.busy} onClose={onClose}>
      {() => <>
        {resource.loading && <ProductLoading label="Loading submission…" />}
        <ProductNotice error={resource.error || (accessLost && status.error)} />
        {submission && (
          <div className="inbox-detail">
            <div className="product-panel-heading">
              <p><time dateTime={submission.createdAt}>{productDate(submission.createdAt)}</time></p>
              <span className="product-pill" data-state={inSpam || emailStatus === 'failed' ? 'bad' : 'neutral'}>{inSpam ? 'Spam' : delivery}</span>
            </div>
            {availableUntil !== undefined && <p className="product-field-hint">{availableUntil
              ? <>{inSpam ? 'Visible in Spam until' : 'Storage expires'} <time dateTime={availableUntil}>{productDate(availableUntil)}</time></>
              : 'No scheduled storage expiration.'}</p>}
            {inSpam && submission.spamReason && <p className="product-inline-note">{submission.spamReason}</p>}
            <dl>
              {Object.entries(submission.fields || {}).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{fieldText(value) || '—'}</dd></div>)}
            </dl>
            {submission.metadata && <SubmissionSource metadata={submission.metadata} />}
            {Boolean(submission.attachments?.length) && (
              <div className="product-attachments">
                <h3>Attachments</h3>
                <ul>{submission.attachments.map(file => <li key={file.id} className="inbox-attachment-row">
                  <span>
                    <a href={`/api${base}/attachments/${encodeURIComponent(file.id)}`} download
                      onClick={() => toast.info(file.name ? `Downloading ${file.name}…` : 'Downloading attachment…')}>{file.name || 'Download file'}</a>
                    {typeof file.size === 'number' && <small>{Math.ceil(file.size / 1000).toLocaleString()} KB</small>}
                  </span>
                  <ProductButton styleType="secondary" aria-haspopup="dialog" aria-label={`Preview ${file.name || 'attachment'}`} onClick={() => setPreview(file)}>
                    <Eye size={16} aria-hidden="true" /> Preview
                  </ProductButton>
                </li>)}</ul>
              </div>
            )}
            <SubmissionDeliveries submission={submission} resource={status} inSpam={inSpam} />
            {canManage && <div className="product-actions">
              <ProductButton styleType="secondary" disabled={action.busy} onClick={move}>
                {inSpam ? <Inbox size={16} aria-hidden="true" /> : <ShieldAlert size={16} aria-hidden="true" />}
                {inSpam ? 'Move to inbox' : 'Mark as spam'}
              </ProductButton>
              <ProductConfirm title="Delete this submission?" description="Permanently remove this entry and its attachments." confirmText="Delete submission" onConfirm={remove} busy={action.busy} />
            </div>}
          </div>
        )}
      </>}
    </WorkspaceDialog>
    {submission && preview && <FilePreview file={preview} files={submission.attachments} onSelect={setPreview}
      workspaceId={workspaceId} fromSubmission onClose={() => setPreview(null)} />}
  </>;
}

function InboxOptions({ label, icon: Icon, count, onOpen, children, className = '' }) {
  const picker = useRef(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      const element = picker.current;
      if (element && !element.contains(event.target)) element.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <details className={`inbox-options ${className}`} ref={picker}
      onToggle={event => { setOpen(event.currentTarget.open); if (event.currentTarget.open) onOpen?.(); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !picker.current.open) return;
        event.preventDefault();
        picker.current.open = false;
        picker.current.querySelector('summary').focus();
      }}>
      <summary className="product-button product-button-secondary"><Icon size={16} aria-hidden="true" /> {label}
        {count > 0 && <span className="inbox-options-count" aria-label={`${count} applied`}>{count}</span>}
      </summary>
      {children}
    </details>
  );
}

function InboxFilters({ folder, sort, days, delivery, field, fields, onChange, onFieldChange, onReset, onOpen, onFind }) {
  const count = Number(sort === 'oldest') + Number(Boolean(days)) + Number(Boolean(delivery)) + Number(Boolean(field));
  return <InboxOptions label="Filters" icon={ListFilter} count={count} onOpen={onOpen} className="inbox-filters">
    <fieldset className="inbox-options-panel">
      <legend>Submission filters</legend>
      <label>Sort order<select value={sort} onChange={event => onChange({ sort: event.target.value === 'oldest' ? 'oldest' : '' })}>
        <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
      </select></label>
      <label>{folder === 'spam' ? 'When flagged' : 'When submitted'}<select value={days} onChange={event => onChange({ days: event.target.value })}>
        <option value="">Any time</option>{historyOptions.map(value => <option key={value} value={value}>Last {value} days</option>)}
      </select></label>
      <label>Delivery status<select value={delivery} onChange={event => onChange({ delivery: event.target.value })}>
        <option value="">Any status</option>{deliveryOptions.map(value => <option key={value} value={value}>{deliveryLabels[value]}</option>)}
      </select></label>
      <label>Search in<select value={field} onChange={event => onFieldChange(event.target.value)}>
        <option value="">All fields</option>{fields.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      {count > 0 && <ProductButton styleType="text" onClick={onReset}>Reset filters</ProductButton>}
      {onFind && <ProductButton styleType="text" aria-keyshortcuts="Meta+F Control+F" onClick={event => {
        const options = event.currentTarget.closest('details');
        options.open = false;
        onFind(options.querySelector('summary'));
      }}>Find on this page</ProductButton>}
    </fieldset>
  </InboxOptions>;
}

function ColumnPicker({ available, visible, onChange, onMove, onOpen, catalog }) {
  return (
    <InboxOptions label="Columns" icon={Columns3} onOpen={onOpen} className="inbox-column-picker">
      <fieldset className="inbox-options-panel">
        <legend>Visible columns</legend>
        {available.map(({ id, label }) => {
          const position = visible.indexOf(id);
          return <div className="inbox-column-option" key={id}>
            <label><input type="checkbox" checked={position !== -1} onChange={event => {
              onChange(event.target.checked ? [...visible, id] : visible.filter(key => key !== id));
            }} /> <span>{label}</span></label>
            {position !== -1 && visible.length > 1 && <div className="inbox-column-moves">
              <button type="button" aria-label={`Move ${label} earlier`} aria-disabled={position === 0}
                onClick={() => { if (position > 0) onMove(id, visible[position - 1]); }}><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" aria-label={`Move ${label} later`} aria-disabled={position === visible.length - 1}
                onClick={() => { if (position < visible.length - 1) onMove(id, visible[position + 1]); }}><ArrowDown size={14} aria-hidden="true" /></button>
            </div>}
          </div>;
        })}
        {catalog.loading && <ProductLoading label="Finding available fields…" />}
        {catalog.error && <button type="button" onClick={catalog.reload}>Retry loading fields</button>}
        <div className="inbox-column-actions">
          <button type="button" onClick={() => onChange('all')}>Show all</button>
          <button type="button" onClick={() => onChange(null)}>Reset columns</button>
        </div>
      </fieldset>
    </InboxOptions>
  );
}

function signInForExport() {
  window.location.reload();
}

function SubmissionCsvForm({ form, workspaceId, folder, columns, filters, rowIds, children }) {
  const toast = useToast();
  const downloadFrame = `submission-export-${useId()}`;
  const [downloadError, setDownloadError] = useState(null);
  const query = new URLSearchParams({ response: 'frame', workspace: workspaceId });

  function readDownloadError(event) {
    const result = event.currentTarget.contentDocument?.querySelector('[data-export-error]');
    if (!result) return;
    const failure = { message: result.textContent, status: Number(result.dataset.exportError) };
    setDownloadError(failure);
    if (failure.status !== 401) toast.error(failure);
  }

  return (
    <form className="inbox-export-form" action={`/api/forms/${form.id}/submissions.csv?${query}`}
      method="post" target={downloadFrame} onSubmit={() => {
        setDownloadError(null);
        toast.info('Preparing CSV download…', 'submission-csv-download');
      }}>
      <input type="hidden" name="folder" value={folder} />
      {rowIds && <input type="hidden" name="ids" value={JSON.stringify(rowIds)} />}
      {filters && <input type="hidden" name="filters" value={JSON.stringify(filters)} />}
      {columns ? <input type="hidden" name="columns" value={JSON.stringify(columns)} /> : <input type="hidden" name="mode" value="all" />}
      {children(downloadError)}
      <iframe hidden name={downloadFrame} title="CSV download result" onLoad={readDownloadError} />
    </form>
  );
}

function SubmissionExport({ form, workspaceId, folder, filters, rowIds, matchingCount, folderCount, tableColumns, onClose }) {
  const query = new URLSearchParams({ folder, workspace: workspaceId });
  const [scope, setScope] = useState(rowIds.length ? 'selected' : 'folder');
  const [columnMode, setColumnMode] = useState('all');
  const [chosen, setChosen] = useState(null);
  const customColumns = columnMode === 'custom';
  const { data, loading, error, reload } = useProductResource(
    customColumns ? `/forms/${form.id}/submissions/export-fields?${query}` : null, workspaceId,
  );
  const catalog = data?.columns ?? [];
  const columns = new Map(catalog.map(column => [column.id, column]));
  for (const column of tableColumns) if (!columns.has(column.id)) columns.set(column.id, column);
  const selected = chosen ?? new Set(catalog.filter(column => column.selected).map(column => column.id));
  const selectedIds = [...selected].filter(id => columns.has(id));
  const matching = scope === 'matching' && Boolean(filters);
  const selectedRows = scope === 'selected' && rowIds.length > 0;
  const tooManyColumns = selectedIds.length > maxCsvColumns;
  const cannotExport = (customColumns && (!data || !selectedIds.length || tooManyColumns)) || (matching && !matchingCount);

  function toggle(id, checked) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setChosen(next);
  }

  return (
    <WorkspaceDialog title="Export submissions" description={`Download a CSV from the ${folder === 'spam' ? 'Spam' : 'Inbox'} folder.`} onClose={onClose}>
      {close => (
        <SubmissionCsvForm form={form} workspaceId={workspaceId} folder={folder}
          columns={customColumns ? selectedIds : undefined} filters={matching ? filters : undefined}
          rowIds={selectedRows ? rowIds : undefined}>
          {downloadError => {
            const authError = downloadError?.status === 401 ? downloadError : error?.status === 401 ? error : null;
            return <>
              {(filters || rowIds.length > 0) && <fieldset className="inbox-export-fields">
                <legend>Rows to export</legend>
                <div className="inbox-export-scopes">
                  <label><input type="radio" name="exportScope" value="folder" checked={scope === 'folder'} onChange={() => setScope('folder')} />
                    All submissions in this folder ({folderCount.toLocaleString()})</label>
                  {filters && <label><input type="radio" name="exportScope" value="matching" checked={matching} disabled={!matchingCount}
                    onChange={() => setScope('matching')} /> Matching submissions ({matchingCount.toLocaleString()})</label>}
                  {rowIds.length > 0 && <label><input type="radio" name="exportScope" value="selected" checked={selectedRows}
                    onChange={() => setScope('selected')} /> Selected submissions ({rowIds.length.toLocaleString()})</label>}
                </div>
                {matching && <p className="product-field-hint">Includes matches across all pages in the selected date order.</p>}
              </fieldset>}
              <fieldset className="inbox-export-fields">
                <legend>Columns to export</legend>
                <SelectField aria-label="Columns to export" value={columnMode} onValueChange={setColumnMode} options={[
                  { value: 'all', label: 'All columns' },
                  { value: 'custom', label: 'Choose columns' },
                ]} />
                {loading && <ProductLoading label="Loading export fields…" />}
                {error && error.status !== 401 && <>
                  <ProductNotice error={error} />
                  <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>
                </>}
                {data && <>
                  {Boolean(tableColumns.length) && <ProductButton styleType="text" className="inbox-export-table-columns"
                    onClick={() => setChosen(new Set(tableColumns.map(column => column.id)))}>Use table columns</ProductButton>}
                  <div className="inbox-export-options">
                    {[...columns.values()].map(({ id, label }) => (
                      <label key={id}>
                        <input type="checkbox" checked={selected.has(id)} onChange={event => toggle(id, event.target.checked)} />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="inbox-export-count" role="status">{selectedIds.length} of {columns.size} columns selected
                    {tooManyColumns && `. Choose up to ${maxCsvColumns} columns.`}</p>
                </>}
              </fieldset>
              {authError && <ProductNotice error={authError} />}
              <div className="product-actions">
                <ProductButton styleType="secondary" onClick={close}>Cancel</ProductButton>
                {authError
                  ? <ProductButton onClick={signInForExport}>Sign in</ProductButton>
                  : <ProductButton type="submit" disabled={cannotExport} data-initial-focus><Download size={16} aria-hidden="true" /> Export CSV</ProductButton>}
              </div>
            </>;
          }}
        </SubmissionCsvForm>
      )}
    </WorkspaceDialog>
  );
}

function ColumnResizer({ label, onResize }) {
  const handle = useRef(null);
  const drag = useRef(null);
  const [width, setWidth] = useState(minimumColumnWidth);

  useLayoutEffect(() => {
    const header = handle.current.parentElement;
    function measure() { setWidth(Math.round(header.getBoundingClientRect().width)); }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  function finish(event) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }

  function resize(next, startWidth) {
    const limited = Math.min(Math.max(startWidth, maximumColumnWidth), Math.max(minimumColumnWidth, next));
    onResize(limited);
  }

  function move(event) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId || current.x === event.clientX) return;
    const next = current.width + Math.round((event.clientX - current.startX) * current.direction);
    current.x = event.clientX;
    resize(next, current.width);
  }

  return <span className="inbox-column-resizer" ref={handle} role="separator" tabIndex={0}
    aria-orientation="vertical" aria-label={`Resize ${label} column`} title={`Resize ${label} column`}
    aria-description="Use the Left and Right Arrow keys to adjust the width."
    aria-valuemin={Math.min(minimumColumnWidth, width)} aria-valuemax={Math.max(maximumColumnWidth, width)}
    aria-valuenow={width} aria-valuetext={`${width} pixels`}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const divider = event.currentTarget;
      divider.focus({ preventScroll: true });
      divider.setPointerCapture(event.pointerId);
      drag.current = {
        pointer: event.pointerId, startX: event.clientX, x: event.clientX,
        direction: getComputedStyle(divider).direction === 'rtl' ? -1 : 1,
        width: Math.round(divider.parentElement.getBoundingClientRect().width),
      };
    }}
    onPointerMove={move} onPointerUp={event => { move(event); finish(event); }}
    onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const divider = event.currentTarget;
      const current = Math.round(divider.parentElement.getBoundingClientRect().width);
      const step = event.shiftKey ? 48 : 16;
      const direction = getComputedStyle(divider).direction === 'rtl' ? -1 : 1;
      resize(current + step * direction * (event.key === 'ArrowRight' ? 1 : -1), current);
    }} />;
}

function tableCellText(item, { id, label }, date) {
  if (id === submittedColumn.id) return date;
  if (id === deliveryColumn.id) return deliveryLabels[item.deliveryStatus] || 'Received';
  return Object.hasOwn(item.fields ?? {}, label) ? fieldText(item.fields[label]) : '';
}

function matchingCells(rows, columns, query) {
  if (!query) return [];
  const matches = [];
  rows.forEach((row, rowIndex) => row.cells.forEach((text, columnIndex) => {
    if (text.normalize('NFKC').toLowerCase().includes(query)) {
      matches.push({ key: `${row.id}:${columns[columnIndex].id}`, rowIndex, columnIndex });
    }
  }));
  return matches;
}

function revealTableCell(region, header, cell) {
  const area = region.getBoundingClientRect();
  const item = cell.getBoundingClientRect();
  const top = area.top + region.clientTop + header.getBoundingClientRect().height;
  const bottom = area.top + region.clientTop + region.clientHeight;
  const left = area.left + region.clientLeft;
  const right = left + region.clientWidth;
  const dx = item.left < left || item.width > region.clientWidth ? item.left - left : Math.max(0, item.right - right);
  const dy = item.top < top || item.height > bottom - top ? item.top - top : Math.max(0, item.bottom - bottom);
  if (dx || dy) region.scrollBy({ left: dx, top: dy });
}

function SubmissionTable({ items, columns, widths, sort, folder, canManage, onSort, onResize, onMove, onSelect, onExport, onModerate, ref }) {
  const toast = useToast();
  const productDate = useProductDate();
  const table = useRef(null);
  const region = useRef(null);
  const dragging = useRef(null);
  const findInput = useRef(null);
  const findOrigin = useRef(null);
  const sortedHeader = useRef(null);
  const selectAll = useRef(null);
  const findStatus = useId();
  const selectionHelp = useId();
  const [dropTarget, setDropTarget] = useState(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findCurrent, setFindCurrent] = useState(null);
  const [checkedRows, setCheckedRows] = useState(new Set());
  const moderation = useProductAction(toast.error);
  const canReorder = columns.length > 1;
  const columnIds = [...columns.map(column => column.id), detailsColumn];
  const columnSizes = widths ? columnIds.map(id => widths[id] ?? 160) : null;
  const sortIndex = columns.findIndex(column => column.id === sort?.id);
  const sortColumn = columns[sortIndex];
  const rows = useMemo(() => {
    const entries = items.map(item => {
      const date = productDate(item.createdAt);
      return { ...item, date, cells: columns.map(column => tableCellText(item, column, date)) };
    });
    if (sortIndex < 0) return entries;
    const sortByDate = sort.id === submittedColumn.id;
    const sortValue = row => sortByDate ? row.createdAt : row.cells[sortIndex];
    return entries.sort((leftRow, rightRow) => {
      const left = sortValue(leftRow);
      const right = sortValue(rightRow);
      if (left === '' || right === '') return Number(left === '') - Number(right === '');
      const comparison = sortByDate ? left.localeCompare(right) : cellOrder.compare(left, right);
      return sort.direction === 'descending' ? -comparison : comparison;
    });
  }, [items, columns, productDate, sort, sortIndex]);
  const cellSelection = useInboxSelection(rows, columns, table, dataColumnOffset, onSelect, cell =>
    revealTableCell(region.current, table.current.tHead, cell));
  const checkedIds = rows.filter(row => checkedRows.has(row.id)).map(row => row.id);
  const allChecked = checkedIds.length === rows.length;
  const inSpam = folder === 'spam';
  const MoveIcon = inSpam ? Inbox : ShieldAlert;
  const findTerm = findText.trim().normalize('NFKC').toLowerCase();
  const matches = useMemo(() => matchingCells(rows, columns, findTerm), [rows, columns, findTerm]);
  const matchKeys = useMemo(() => new Set(matches.map(match => match.key)), [matches]);
  const activeIndex = matches.findIndex(match => match.key === findCurrent);
  const activeMatch = matches[activeIndex];
  const matchCount = matches.length ? `${matches.length.toLocaleString()} ${matches.length === 1 ? 'result' : 'results'}` : 'No results';
  const findResult = activeMatch ? `${(activeIndex + 1).toLocaleString()} of ${matchCount}` : matchCount;

  useLayoutEffect(() => {
    if (findOpen) {
      findInput.current?.focus({ preventScroll: true });
    } else if (findOrigin.current) {
      const origin = findOrigin.current;
      findOrigin.current = null;
      (origin.isConnected ? origin : region.current)?.focus({ preventScroll: true });
    }
  }, [findOpen]);

  useLayoutEffect(() => {
    if (!activeMatch || !findOpen) return;
    const { rowIndex, columnIndex } = activeMatch;
    const cell = table.current?.tBodies[0]?.rows[rowIndex]?.cells[columnIndex + dataColumnOffset];
    if (cell) revealTableCell(region.current, table.current.tHead, cell);
  }, [activeMatch, findOpen]);

  useLayoutEffect(() => {
    selectAll.current.indeterminate = checkedIds.length > 0 && !allChecked;
  }, [allChecked, checkedIds.length]);

  function toggleRow(id, checked) {
    moderation.clearError();
    setCheckedRows(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function moderate(action) {
    return moderation.run(() => onModerate(action, checkedIds));
  }

  function openFind(origin) {
    if (findOpen) {
      findInput.current?.focus({ preventScroll: true });
      return;
    }
    findOrigin.current = origin;
    setFindOpen(true);
  }

  useImperativeHandle(ref, () => ({ openFind }));

  function closeFind() {
    setFindText('');
    setFindCurrent(null);
    setFindOpen(false);
  }

  function moveFind(step) {
    if (!matches.length) return;
    const next = activeIndex === -1 ? (step > 0 ? 0 : matches.length - 1) : (activeIndex + step + matches.length) % matches.length;
    setFindCurrent(matches[next].key);
  }

  function findKeys(event) {
    if ((findOpen || columns.length > 0) && event.key.toLowerCase() === 'f' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      openFind(event.target);
    } else if (event.key === 'Escape' && findOpen) {
      event.preventDefault();
      closeFind();
    }
  }

  function changeWidth(id, width) {
    const baseline = widths ?? Object.fromEntries(columnIds.map((key, index) => [
      key, Math.round(table.current.tHead.rows[0].cells[index + dataColumnOffset].getBoundingClientRect().width),
    ]));
    onResize(id, width, baseline);
  }

  function endDrag() {
    dragging.current = null;
    setDropTarget(null);
  }

  return (
    <div className="inbox-table-section" onKeyDown={findKeys}>
      {checkedIds.length > 0 && <div role="group" aria-label="Selected submissions" className="inbox-row-actions">
        <p role="status">{checkedIds.length.toLocaleString()} selected</p>
        <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={moderation.busy} onClick={() => onExport(checkedIds)}>
          <Download size={16} aria-hidden="true" /> Export selected
        </ProductButton>
        {canManage && <>
          <ProductButton styleType="secondary" disabled={moderation.busy} onClick={() => void moderate(inSpam ? 'restore' : 'spam')}>
            <MoveIcon size={16} aria-hidden="true" /> {inSpam ? 'Restore to Inbox' : 'Move to Spam'}
          </ProductButton>
          <ProductConfirm title={`Delete ${checkedIds.length} ${checkedIds.length === 1 ? 'submission' : 'submissions'}?`}
            description="This permanently deletes the selected submissions and their attachments."
            confirmText="Delete selected" triggerIcon={Trash2} onConfirm={() => moderate('delete')} busy={moderation.busy} />
        </>}
        <ProductButton styleType="text" disabled={moderation.busy} onClick={() => { setCheckedRows(new Set()); moderation.clearError(); selectAll.current?.focus(); }}>
          Clear selection
        </ProductButton>
      </div>}
      {(sortColumn || cellSelection.count > 0) && <div className="inbox-table-actions">
        {sortColumn && <div className="inbox-page-sort">
          <p role="status">Page sorted by {sortColumn.label}, {sort.direction}.</p>
          <ProductButton styleType="text" onClick={() => { sortedHeader.current?.focus(); onSort(null); }}>Clear page sort</ProductButton>
        </div>}
        {cellSelection.count > 0 && <div className="inbox-selection-actions">
          <ProductButton className="inbox-copy-selection" styleType="text" onClick={cellSelection.copySelection}>
            <Copy size={16} aria-hidden="true" /> Copy selection
          </ProductButton>
          <span role="status">{cellSelection.status}</span>
        </div>}
      </div>}
      {findOpen && <form className="inbox-table-find" role="search" aria-label="Find in submission table"
        onSubmit={event => { event.preventDefault(); moveFind(1); }}>
        <label className="product-search"><Search size={17} aria-hidden="true" /><input ref={findInput} type="search" aria-label="Find in table"
          aria-describedby={findStatus} value={findText} maxLength={120} placeholder="Find in visible cells" autoComplete="off"
          onChange={event => { setFindText(event.target.value); setFindCurrent(null); }}
          onKeyDown={event => { if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); moveFind(-1); } }} /></label>
        <p id={findStatus} role="status">{findTerm && findResult}</p>
        <div className="inbox-table-find-actions">
          <ProductButton styleType="secondary" aria-label="Previous result" disabled={!matches.length} onClick={() => moveFind(-1)}><ArrowUp size={16} aria-hidden="true" /></ProductButton>
          <ProductButton styleType="secondary" aria-label="Next result" disabled={!matches.length} onClick={() => moveFind(1)}><ArrowDown size={16} aria-hidden="true" /></ProductButton>
          <ProductButton styleType="text" aria-label="Close table find" onClick={closeFind}><X size={18} aria-hidden="true" /></ProductButton>
        </div>
      </form>}
      {columns.length > 0 && <p id={selectionHelp} className="inbox-selection-help">Use arrow keys to move between cells. Hold Shift to select more cells. Use the copy shortcut or Copy selection.</p>}
      <div className="inbox-table-wrap" ref={region} role="region" aria-label="Submission table" aria-describedby={columns.length ? selectionHelp : undefined}
        tabIndex={0} data-find-active={findOpen || undefined}>
        <table className="inbox-table" ref={table} data-sized={widths ? '' : undefined}
          style={columnSizes ? { width: columnSizes.reduce((total, size) => total + size, checkboxColumnWidth) } : undefined} {...cellSelection.tableProps}>
          {columnSizes && <colgroup><col style={{ width: checkboxColumnWidth }} />{columnIds.map((id, index) => <col key={id} style={{ width: columnSizes[index] }} />)}</colgroup>}
          <thead><tr>
            <th scope="col" className="inbox-row-check" style={{ width: checkboxColumnWidth }}>
              <label><input ref={selectAll} type="checkbox" aria-label="Select all submissions on this page"
                disabled={moderation.busy} checked={allChecked} onChange={event => {
                  setCheckedRows(new Set(event.target.checked ? rows.map(row => row.id) : []));
                  moderation.clearError();
                }} /></label>
            </th>
            {columns.map(({ id, label }) => {
              const direction = sort?.id === id ? sort.direction : undefined;
              const SortIcon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown;
              return <th scope="col" aria-label={label} aria-sort={direction} className="inbox-column-name" key={id}
                data-column-drop={dropTarget === id || undefined}
                onDragOver={event => {
                  if (!dragging.current) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDropTarget(dragging.current === id ? null : id);
                }}
                onDrop={event => {
                  if (!dragging.current) return;
                  event.preventDefault();
                  onMove(dragging.current, id);
                  endDrag();
                }}>
                <span className="inbox-column-heading" draggable={canReorder} onDragStart={event => {
                  if (!canReorder) return;
                  dragging.current = id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-forms4web-column', 'column');
                }} onDragEnd={endDrag}>
                  {canReorder && <GripVertical className="inbox-column-grip" size={13} aria-hidden="true" />}
                  <button ref={direction ? sortedHeader : undefined} type="button" className="inbox-column-sort" aria-label={`Sort this page by ${label}`}
                    onClick={() => onSort({ id, direction: direction === 'ascending' ? 'descending' : 'ascending' })}>
                    <span>{label}</span><SortIcon size={14} aria-hidden="true" />
                  </button>
                </span>
                <ColumnResizer label={label} onResize={width => changeWidth(id, width)} />
              </th>;
            })}
            <th scope="col" className="inbox-open-column">Details</th>
          </tr></thead>
          <tbody>{rows.map(({ id: submissionId, createdAt, date, cells, deliveryStatus }, rowIndex) => {
            const checked = checkedRows.has(submissionId);
            return <tr key={submissionId} data-row-selected={checked || undefined}>
              <td className="inbox-row-check"><label><input type="checkbox" checked={checked} disabled={moderation.busy}
                aria-label={`Select submission ${rowIndex + 1} from ${date}`} onChange={event => toggleRow(submissionId, event.target.checked)} /></label></td>
              {columns.map(({ id }, index) => {
                const key = `${submissionId}:${id}`;
                const selected = activeMatch?.key === key;
                const appearance = { ...cellSelection.cellProps(rowIndex, index), 'aria-current': selected || undefined,
                  'data-find-match': selected ? 'current' : matchKeys.has(key) || undefined };
                const value = cells[index];
                if (id === submittedColumn.id) return <td key={id} {...appearance} className="inbox-datetime"><button type="button" onClick={() => onSelect(submissionId)}><time dateTime={createdAt}>{date}</time></button></td>;
                if (id === deliveryColumn.id) return <td key={id} {...appearance}><span className="product-pill" data-state={deliveryStatus === 'failed' || deliveryStatus === 'quarantined' ? 'bad' : 'neutral'}>{value}</span></td>;
                return <td key={id} {...appearance} title={value.length > 45 ? value.slice(0, 200) : undefined}><span className="inbox-truncate">{value || '—'}</span></td>;
              })}
              <td className="inbox-open-column"><button type="button" className="inbox-open-entry" aria-label={`Open submission from ${date}`} onClick={() => onSelect(submissionId)}>
                <ArrowUpRight size={16} aria-hidden="true" />
              </button></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </div>
  );
}

export default function FormInbox({ form, session, onChanged, onSummaryChanged }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const { state: locationState } = useLocation();
  const navigate = useNavigate();
  const folderBaseId = useId();
  const folderPanel = useRef(null);
  const tableActions = useRef(null);
  const activeMailbox = useRef(null);
  const focusAfterModeration = useRef(false);
  const workspaceId = session.workspace.id;
  const userId = session.user.id;
  const inboxScope = `${workspaceId}:${userId}`;
  const folder = params.get('folder') === 'spam' ? 'spam' : 'inbox';
  const inactiveFolder = folder === 'inbox' ? 'spam' : 'inbox';
  const active = params.get('submission');
  const storedView = locationState?.submissionInboxView;
  const view = storedView?.formId === form.id && storedView.workspaceId === workspaceId &&
    storedView.userId === userId && storedView.folder === folder ? storedView : null;
  const search = view?.search;
  const term = search?.term ?? '';
  const searchField = search?.field ?? '';
  const [draft, setDraft] = useState(term);
  const [draftField, setDraftField] = useState(searchField);
  const [columnPreferences, setColumnPreferences] = useState({});
  const [fieldFolders, setFieldFolders] = useState({});
  const [exportRows, setExportRows] = useState(null);
  const number = Number(params.get('offset'));
  const folderOffset = Number.isInteger(number) && number >= 0 && number <= 1_000_000 ? number : 0;
  const offset = search?.offset ?? folderOffset;
  const sort = params.get('sort') === 'oldest' ? 'oldest' : 'newest';
  const daysFilter = historyOptions.includes(params.get('days')) ? params.get('days') : '';
  const delivery = deliveryOptions.includes(params.get('delivery')) ? params.get('delivery') : '';
  const filtered = Boolean(daysFilter || delivery);
  const exportFilters = term || filtered || sort === 'oldest' ? {
    sort, ...(daysFilter && { days: Number(daysFilter) }), ...(delivery && { delivery }),
    ...(term && { q: term, ...(searchField && { field: searchField }) }),
  } : undefined;
  const query = new URLSearchParams({ folder, offset, workspace: workspaceId });
  if (sort === 'oldest') query.set('sort', sort);
  if (daysFilter) query.set('days', daysFilter);
  if (delivery) query.set('delivery', delivery);
  const path = `/forms/${form.id}/submissions`;
  const workspaceQuery = new URLSearchParams({ workspace: workspaceId });
  const spamStatusPath = `${path}/spam-status?${workspaceQuery}`;
  const searchRequest = useMemo(() => term ? { method: 'POST', body: {
    q: term, field: searchField || undefined, folder, offset, sort, days: daysFilter || undefined, delivery: delivery || undefined,
  } } : undefined, [term, searchField, folder, offset, sort, daysFilter, delivery, inboxScope]);
  const { data, loading, error, reload } = useProductResource(
    searchRequest ? `${path}/search?${workspaceQuery}` : `${path}?${query}`, searchRequest ?? inboxScope, 0, searchRequest,
  );
  const { data: spamStatus, reload: reloadSpamStatus } = useProductResource(spamStatusPath, inboxScope, 30_000);
  const spamObservedThrough = folder === 'spam' && !active ? data?.observedThrough : undefined;
  const mailboxView = searchRequest ?? `${path}?${query}&account=${inboxScope}`;
  const catalog = useProductResource(fieldFolders[folder]
    ? `${path}/export-fields?${new URLSearchParams({ folder, workspace: workspaceId })}` : null, workspaceId);
  const items = data?.submissions || [];
  const pageFields = inboxColumns(items);
  const catalogFields = (catalog.data?.columns || []).filter(column => column.id.startsWith('field:')).map(column => column.label);
  const preference = columnPreferences[folder] ?? {};
  const pinnedFields = (preference.selected === 'all' ? [] : preference.selected ?? [])
    .filter(id => id.startsWith('field:')).map(id => id.slice(6));
  const fields = [...new Set([...pageFields, ...catalogFields, ...pinnedFields])];
  const options = [submittedColumn, deliveryColumn, ...fields.map(label => ({ id: `field:${label}`, label }))];
  const columnsById = new Map(options.map(column => [column.id, column]));
  const storedOrder = preference.order ?? [];
  const orderedIds = new Set([...storedOrder, ...columnsById.keys()]);
  const available = [...orderedIds].map(id => columnsById.get(id)).filter(Boolean);
  const selectedColumns = preference.selected === 'all' ? available.map(column => column.id)
    : preference.selected ?? [submittedColumn.id, ...pageFields.slice(0, 5).map(key => `field:${key}`)];
  const visibleColumns = available.filter(column => selectedColumns.includes(column.id));
  const visibleIds = visibleColumns.map(column => column.id);
  const searchFields = [...new Set([...fields, ...(draftField ? [draftField] : [])])].sort((a, b) => a.localeCompare(b));
  const canManage = session.workspace.canManageForms;

  useLayoutEffect(() => {
    activeMailbox.current = mailboxView;
    return () => { activeMailbox.current = null; };
  }, [mailboxView]);

  useEffect(() => {
    if (loading || !focusAfterModeration.current) return;
    focusAfterModeration.current = false;
    folderPanel.current?.focus({ preventScroll: true });
  }, [loading]);

  useEffect(() => {
    if (!spamObservedThrough || !spamStatus?.firstNewAt || spamStatus.firstNewAt > spamObservedThrough) return;
    const controller = new AbortController();
    let attempted = false;

    async function markViewed() {
      if (attempted || document.hidden) return;
      attempted = true;
      try {
        await productApi(spamStatusPath, { method: 'POST', body: { through: spamObservedThrough }, signal: controller.signal });
        if (!controller.signal.aborted) reloadSpamStatus();
      } catch {
        // Try again when a fresh folder status arrives or the folder is reopened.
      }
    }

    void markViewed();
    document.addEventListener('visibilitychange', markViewed);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', markViewed);
    };
  }, [reloadSpamStatus, spamObservedThrough, spamStatus, spamStatusPath]);

  useEffect(() => {
    setDraft(term);
    setDraftField(searchField);
  }, [folder, term, searchField]);

  const commitLiveSearch = useEffectEvent((nextTerm, field) => {
    updateFilters({}, nextTerm ? { term: nextTerm, field } : null, Boolean(term));
  });

  useEffect(() => {
    const nextTerm = draft.trim();
    if (active || (nextTerm === term && (!term || draftField === searchField))) return;
    const timer = window.setTimeout(() => commitLiveSearch(nextTerm, draftField), nextTerm ? 450 : 0);
    return () => window.clearTimeout(timer);
  }, [active, draft, draftField, folder, searchField, term]);

  useEffect(() => {
    setExportRows(null);
  }, [folder]);

  function setInboxLocation(next, { search: nextSearch, openedFromList = false, replace = false } = {}) {
    next.set('workspace', workspaceId);
    setParams(next, { replace, preventScrollReset: true, state: nextSearch || openedFromList ? {
      submissionInboxView: {
        formId: form.id, workspaceId, userId, folder: next.get('folder') === 'spam' ? 'spam' : 'inbox',
        search: nextSearch, openedFromList,
      },
    } : null });
  }

  function updateQuery(id, nextFolder, nextOffset, options) {
    const next = new URLSearchParams(params);
    if (id) next.set('submission', id);
    else next.delete('submission');
    if (nextFolder === 'spam') next.set('folder', 'spam');
    else next.delete('folder');
    if (nextFolder !== folder) {
      next.delete('delivery');
      next.delete('days');
    }
    const nextSearch = search && nextFolder === folder ? { ...search, offset: nextOffset } : undefined;
    if (!nextSearch && nextOffset) next.set('offset', String(nextOffset));
    else next.delete('offset');
    setInboxLocation(next, { ...options, search: nextSearch });
  }

  function closeDetail() {
    if (view?.openedFromList) navigate(-1);
    else updateQuery(null, folder, offset, { replace: true });
  }

  function setOffset(nextOffset) {
    updateQuery(null, folder, nextOffset);
  }

  function switchFolder(id) {
    if (id === folder) return;
    reloadSpamStatus();
    updateQuery(null, id, 0);
  }

  function updateFilters(changes, nextSearch = search, replace = false) {
    const next = new URLSearchParams(params);
    next.delete('offset');
    next.delete('submission');
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setInboxLocation(next, { search: nextSearch && { ...nextSearch, offset: 0 }, replace });
  }

  function resetFilters() {
    setDraftField('');
    const nextTerm = draft.trim();
    updateFilters({ sort: '', days: '', delivery: '' }, nextTerm ? { term: nextTerm, field: '' } : null);
  }

  function loadFields() {
    if (!fieldFolders[folder]) setFieldFolders(previous => ({ ...previous, [folder]: true }));
  }

  function refresh() {
    reload();
    reloadSpamStatus();
    if (fieldFolders[folder]) catalog.reload();
  }

  function sortPage(nextSort) {
    setColumnPreferences(previous => ({
      ...previous, [folder]: { ...previous[folder], sort: nextSort },
    }));
  }

  function chooseColumns(choice) {
    setColumnPreferences(previous => {
      if (choice === null) return { ...previous, [folder]: {} };
      const saved = previous[folder];
      const sort = choice === 'all' || choice.includes(saved?.sort?.id) ? saved?.sort : null;
      return { ...previous, [folder]: { ...saved, selected: choice, sort } };
    });
  }

  function moveColumn(id, target) {
    const order = [...orderedIds];
    const sourceIndex = order.indexOf(id);
    const targetIndex = order.indexOf(target);
    if (sourceIndex === targetIndex || sourceIndex === -1 || targetIndex === -1) return;
    order.splice(sourceIndex, 1);
    order.splice(targetIndex, 0, id);
    setColumnPreferences(previous => ({
      ...previous, [folder]: { ...previous[folder], selected: preference.selected ?? visibleIds, order },
    }));
  }

  function resizeColumn(id, width, baseline) {
    setColumnPreferences(previous => {
      const saved = previous[folder];
      const knownWidths = saved?.widths ?? baseline;
      if (knownWidths[id] === width) return previous;
      return { ...previous, [folder]: { ...saved, widths: { ...knownWidths, [id]: width } } };
    });
  }

  function changed(message) {
    const reflow = offset > 0 && items.length === 1;
    updateQuery(null, folder, reflow ? Math.max(0, offset - data.limit) : offset, { replace: true });
    if (!reflow) reload();
    reloadSpamStatus();
    if (fieldFolders[folder]) catalog.reload();
    toast.success(message);
    onChanged();
  }

  async function moderateRows(action, ids) {
    const { changed, outsideHistory } = await productApi(`${path}/bulk?${new URLSearchParams({ workspace: workspaceId })}`, {
      method: 'POST', body: { action, folder, ids },
    });
    if (activeMailbox.current !== mailboxView) {
      reloadSpamStatus();
      return;
    }
    focusAfterModeration.current = true;
    const count = `${changed.toLocaleString()} ${changed === 1 ? 'submission' : 'submissions'}`;
    const outcome = { spam: 'moved to Spam', restore: 'restored', delete: 'deleted' }[action];
    const historyNote = outsideHistory ? ` ${outsideHistory.toLocaleString()} ${outsideHistory === 1 ? 'is' : 'are'} outside your Inbox history.` : '';
    toast.success(`${count} ${outcome}.${historyNote}`);
    const remaining = data.total - changed;
    if (offset > 0 && remaining <= offset) {
      const previousPage = Math.max(0, Math.floor((remaining - 1) / data.limit) * data.limit);
      updateQuery(null, folder, previousPage, { replace: true });
      reloadSpamStatus();
      if (fieldFolders[folder]) catalog.reload();
    } else refresh();
    onChanged();
  }

  const singular = data?.total === 1;
  const label = folder === 'spam' ? (singular ? 'spam entry' : 'spam entries') : (singular ? 'submission' : 'submissions');
  const { plan, submissionHistoryDays, retentionDays } = session.workspace;
  const days = folder === 'spam' ? data?.spamHistoryDays : submissionHistoryDays ?? retentionDays;
  const canUpgradeHistory = canManage && (plan === 'free' || (folder !== 'spam' && plan === 'starter'));
  return (
    <section className="product-panel inbox-panel" aria-label="Submissions">
      <div className="inbox-toolbar">
        <div className="inbox-toolbar-start">
          <FolderTabs folder={folder} baseId={folderBaseId} spamStatus={spamStatus} onChange={switchFolder} />
          <p className="inbox-result-count" role="status">
            {data && <>{data.total.toLocaleString()} {term ? 'matching ' : ''}{label}</>}
          </p>
        </div>
        <div className="inbox-tool-actions">
          <InboxFilters key={`filters-${folder}`} folder={folder} sort={sort} days={daysFilter} delivery={delivery} field={draftField} fields={searchFields}
            onOpen={loadFields} onChange={updateFilters} onFieldChange={setDraftField} onReset={resetFilters}
            onFind={items.length > 0 && visibleColumns.length > 0 ? origin => tableActions.current?.openFind(origin) : undefined} />
          <ColumnPicker key={`columns-${folder}`} available={available} visible={visibleIds} catalog={catalog}
            onOpen={loadFields} onMove={moveColumn} onChange={chooseColumns} />
          <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={!data?.folderTotal} onClick={() => setExportRows([])}>
            <Download size={16} aria-hidden="true" /> Export
          </ProductButton>
          <ProductIconButton className="product-icon-button inbox-refresh" icon={RefreshCw} label="Refresh submissions"
            onClick={() => { refresh(); onSummaryChanged(); }} disabled={loading} />
        </div>
        <div className="inbox-search product-search" role="search" aria-label="Submission search">
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Search submissions" value={draft} maxLength={120} autoComplete="off"
            onChange={event => setDraft(event.target.value)} placeholder="Search" />
          {draft && <button type="button" className="inbox-clear-search" aria-label="Clear search" onClick={event => {
            event.currentTarget.parentElement.querySelector('input')?.focus();
            setDraft('');
          }}><X size={15} aria-hidden="true" /></button>}
        </div>
      </div>
      <div role="tabpanel" id={`${folderBaseId}-${inactiveFolder}-panel`} aria-labelledby={`${folderBaseId}-${inactiveFolder}-tab`} hidden />
      <div ref={folderPanel} role="tabpanel" id={`${folderBaseId}-${folder}-panel`} aria-labelledby={`${folderBaseId}-${folder}-tab`} tabIndex={0}>
        {loading && <ProductLoading label={term ? 'Searching submissions…' : folder === 'spam' ? 'Loading spam…' : 'Loading submissions…'} />}
        <ProductNotice error={error} />
        {data && !data.total && term && <p className="product-inline-note" role="status">No submissions match your search.</p>}
        {data && !data.total && !term && filtered && <p className="product-inline-note" role="status">No entries match these filters.</p>}
        {data && !data.total && !term && !filtered && (folder === 'spam'
          ? <ProductEmpty icon={ShieldAlert} heading="No spam submissions">Flagged entries will appear here.</ProductEmpty>
          : <ProductEmpty icon={Inbox} heading="No submissions yet" action={<ProductLink styleType="secondary" to={`/app/forms/${form.id}`}>Open form setup</ProductLink>}>Send a test message or connect your website to see entries here.</ProductEmpty>
        )}
        {items.length > 0 && <SubmissionTable key={`table-${folder}`} ref={tableActions} items={items} columns={visibleColumns} widths={preference.widths} sort={preference.sort} onSort={sortPage}
          folder={folder} canManage={canManage} onExport={setExportRows} onModerate={moderateRows}
          onResize={resizeColumn} onMove={moveColumn} onSelect={id => updateQuery(id, folder, offset, { openedFromList: true })} />}
        {data?.total > data?.limit && items.length > 0 && (
          <div className="product-pagination" aria-label="Submission pages">
            <p>{offset + 1}–{offset + items.length} of {data.total}</p>
            <ProductButton styleType="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - data.limit))}>Previous</ProductButton>
            <ProductButton styleType="secondary" disabled={offset + data.limit >= data.total} onClick={() => setOffset(offset + data.limit)}>Next</ProductButton>
          </div>
        )}
        {data?.total > 0 && !items.length && offset > 0 && <ProductButton styleType="secondary" onClick={() => setOffset(0)}>Back to latest</ProductButton>}
        <div className="inbox-history">
          {days > 0 && <p>{folder === 'spam' ? `Spam history covers the last ${days} days.` : `This inbox shows stored submissions from the last ${days} days.`}</p>}
          {canUpgradeHistory && <ProductLink styleType="text" to={workspaceBillingPath('/app/billing', workspaceId,
            { upgrade: 'true', feature: folder === 'spam' ? 'spam-history' : 'submission-history' })}>Explore longer history</ProductLink>}
          <ProviderLink className="inbox-api-link" to="/docs/submissions-api">Use the API <ArrowUpRight size={14} aria-hidden="true" /></ProviderLink>
        </div>
      </div>
      {active && <SubmissionDialog key={active} form={form} id={active} workspaceId={workspaceId} canManage={canManage}
        linkedFolder={view?.openedFromList ? undefined : folder}
        onFolderResolved={resolved => updateQuery(active, resolved, 0, { replace: true })}
        onClose={closeDetail} onChanged={changed} onDeliverySettled={reload} />}
      {exportRows && <SubmissionExport key={`export-${folder}`} form={form} workspaceId={workspaceId} folder={folder} filters={exportFilters}
        rowIds={exportRows} matchingCount={data?.total ?? 0} folderCount={data?.folderTotal ?? 0} tableColumns={visibleColumns} onClose={() => setExportRows(null)} />}
    </section>
  );
}
