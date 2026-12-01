import { ChevronLeft, ChevronRight, Download, Eye, File, FileText, HardDrive, Image, Search, Trash2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { ProductButton, ProductEmpty, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UpgradeFeatureButton } from './WorkspaceUpgrade';
import './workspace-files.css';

const FilePdfPreview = lazy(() => import('./FilePdfPreview'));
const fileIcons = { image: Image, document: FileText, other: File };
const fileLabels = { image: 'Image', document: 'Document', other: 'Other' };
const initialFilters = { q: '', form: '', kind: '', sort: 'newest', offset: 0 };
const sizeFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function formatBytes(bytes) {
  if (bytes < 1000) return `${sizeFormatter.format(bytes)} B`;
  if (bytes < 1_000_000) return `${sizeFormatter.format(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${sizeFormatter.format(bytes / 1_000_000)} MB`;
  return `${sizeFormatter.format(bytes / 1_000_000_000)} GB`;
}

function filePath(file) {
  return `/workspace/files/${encodeURIComponent(file.id)}`;
}

function submissionLink(file) {
  const query = new URLSearchParams({ submission: file.submissionId });
  if (file.spam) query.set('folder', 'spam');
  return `/app/forms/${encodeURIComponent(file.formId)}/submissions?${query}`;
}

function DownloadFile({ file, compact = false, initialFocus = false }) {
  const label = compact ? `Download ${file.name}` : undefined;
  return (
    <a className={compact ? 'product-icon-button workspace-file-action' : 'product-button product-button-secondary'}
      href={`/api${filePath(file)}/download`} download aria-label={label} title={label} data-initial-focus={initialFocus || undefined}>
      <Download size={17} aria-hidden="true" />{!compact && ' Download file'}
    </a>
  );
}

function StorageSummary({ storage, session }) {
  const { used, limit } = storage;
  const canManage = session.workspace.role === 'owner';
  const available = Math.max(0, limit - used);
  return (
    <section className="product-panel workspace-file-storage" aria-labelledby="workspace-file-storage-heading">
      <span className="product-icon-tile" data-color="mint"><HardDrive size={20} aria-hidden="true" /></span>
      <div className="workspace-file-storage-details">
        <h2 id="workspace-file-storage-heading">Attachment storage</h2>
        {limit > 0 ? (
          <>
            <p><strong>{formatBytes(used)} used</strong> of {formatBytes(limit)} · {formatBytes(available)} available</p>
            <progress max={limit} value={Math.min(used, limit)} aria-label="Attachment storage used" />
            {used > limit && <p>Download or delete files to bring your workspace back within its storage limit.</p>}
          </>
        ) : (
          <p>{used > 0 ? `${formatBytes(used)} stored from your previous plan. You can download or delete these files.` : 'Choose a plan with file uploads to start collecting attachments.'}</p>
        )}
      </div>
      {canManage && (limit > 0 ? (
        <ProductLink styleType="secondary" to="/app/billing?addons=storage">Add storage</ProductLink>
      ) : <UpgradeFeatureButton feature="attachments">Explore upload plans</UpgradeFeatureButton>)}
    </section>
  );
}

function PreviewNavigation({ files, currentId, onSelect }) {
  const index = files?.findIndex(file => file.id === currentId) ?? -1;
  if (index < 0 || files.length < 2 || !onSelect) return null;
  const previous = files[index - 1];
  const next = files[index + 1];

  return <div className="workspace-file-preview-navigation" role="group" aria-label="Browse attachments">
    <ProductButton styleType="secondary" aria-disabled={!previous} onClick={() => { if (previous) onSelect(previous); }}>
      <ChevronLeft size={16} aria-hidden="true" /> Previous file
    </ProductButton>
    <p role="status">File {index + 1} of {files.length}</p>
    <ProductButton styleType="secondary" aria-disabled={!next} onClick={() => { if (next) onSelect(next); }}>
      Next file <ChevronRight size={16} aria-hidden="true" />
    </ProductButton>
  </div>;
}

export function FilePreview({ file: attachment, files, onSelect, workspaceId, onClose, focusDownload = false, fromSubmission = false }) {
  const metadata = useProductResource(fromSubmission ? filePath(attachment) : null, workspaceId);
  const file = fromSubmission ? metadata.data?.file : attachment;
  const path = `${filePath(attachment)}/preview`;
  const date = useProductDate();
  const textPreview = useProductResource(file?.preview === 'text' ? path : null, workspaceId);
  const [failedImage, setFailedImage] = useState(null);
  const imageError = failedImage === attachment.id;
  return (
    <WorkspaceDialog title={file?.name || attachment.name || 'Attachment'} description={file && `${formFileLabel(file)} · ${formatBytes(file.size)}`} wide onClose={onClose}>
      {close => <>
        <PreviewNavigation files={files} currentId={attachment.id} onSelect={onSelect} />
        {metadata.loading && <ProductLoading label="Opening attachment…" />}
        <ProductNotice error={metadata.error} />
        {metadata.error && metadata.error.status !== 404 && <ProductButton styleType="secondary" onClick={metadata.reload}>Try again</ProductButton>}
        {file && <>
          {focusDownload && <div className="product-actions"><DownloadFile file={file} initialFocus /></div>}
          {file.preview === 'image' && !imageError && (
            <div className="workspace-file-preview"><img key={file.id} src={`/api${path}`} alt={`Preview of ${file.name}`} onError={() => setFailedImage(file.id)} /></div>
          )}
          {file.preview === 'pdf' && (
            <Suspense fallback={<ProductLoading label="Loading PDF viewer…" />}>
              <FilePdfPreview key={file.id} src={`/api${path}`} name={file.name} />
            </Suspense>
          )}
          {file.preview === 'text' && (
            <>
              {textPreview.loading && <ProductLoading label="Loading preview…" />}
              <ProductNotice error={textPreview.error} />
              {textPreview.data && (
                <div className="workspace-file-preview">
                  <pre>{textPreview.data.text || 'This document is empty.'}</pre>
                  {textPreview.data.truncated && <p className="workspace-file-preview-link">Download to read the complete file.</p>}
                </div>
              )}
            </>
          )}
          {(!file.preview || imageError) && <p className="product-inline-note">Download this file to open it in a compatible app.</p>}
          <dl className="workspace-file-details">
            <div><dt>Form</dt><dd>{file.formName}</dd></div>
            <div><dt>Submitted</dt><dd><time dateTime={file.createdAt}>{date(file.createdAt)}</time></dd></div>
            <div>
              <dt>{file.availableUntil ? 'Available until' : 'Availability'}</dt>
              <dd>{file.availableUntil ? <time dateTime={file.availableUntil}>{date(file.availableUntil)}</time> : 'No scheduled expiration'}</dd>
            </div>
          </dl>
          {!fromSubmission && file.canOpenSubmission === false && <p className="product-inline-note">This submission is outside your dashboard history.</p>}
          <div className="product-actions">
            {!fromSubmission && file.canOpenSubmission !== false && <ProductLink styleType="secondary" to={submissionLink(file)} onClick={close}>View submission</ProductLink>}
            {!focusDownload && <DownloadFile file={file} />}
          </div>
        </>}
      </>}
    </WorkspaceDialog>
  );
}

export function WorkspaceFileLink({ session, onSession }) {
  const { fileId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const workspace = session.workspaces.find(item => item.id === params.get('workspace') && item.id !== session.workspace.id);
  const resource = useProductResource(workspace ? null : filePath({ id: fileId }), session.workspace.id);
  const action = useProductAction();

  if (workspace) {
    return <section className="product-panel">
      <h2>Open {workspace.name}</h2>
      <p>This attachment belongs to a different workspace.</p>
      <ProductNotice error={action.error} />
      <div className="product-actions">
        <ProductButton disabled={action.busy} onClick={() => {
          void action.run(async () => onSession(await productApi('/workspace/switch', { method: 'POST', body: { id: workspace.id } })));
        }}>Open workspace</ProductButton>
        <ProductLink styleType="secondary" to="/app/files">File manager</ProductLink>
      </div>
    </section>;
  }

  if (resource.loading) return <ProductLoading label="Opening attachment…" />;
  const file = resource.data?.file;
  return <>
    <section className="product-panel">
      <h2>Attachment</h2>
      <ProductNotice error={resource.error?.status === 404 ? { message: 'This file is no longer available in this workspace.' } : resource.error} />
      <div className="product-actions">
        <ProductLink styleType="secondary" to="/app/files">File manager</ProductLink>
        {resource.error && resource.error.status !== 404 && <ProductButton styleType="secondary" onClick={resource.reload}>Try again</ProductButton>}
      </div>
    </section>
    {file && <FilePreview file={file} workspaceId={session.workspace.id} onClose={() => navigate('/app/files', { replace: true })} focusDownload />}
  </>;
}

function formFileLabel(file) {
  return file.preview === 'pdf' ? 'PDF document' : fileLabels[file.kind];
}

function DeleteFilesDialog({ files, busy, error, onClose, onDelete }) {
  const multiple = files.length > 1;
  return (
    <WorkspaceDialog title={multiple ? `Delete ${files.length} files?` : 'Delete file?'}
      description={multiple ? 'The selected attachments will be permanently removed from their submissions.' : `${files[0].name} will be permanently removed from its submission.`}
      onClose={onClose} busy={busy}>
      {close => (
        <>
          <ProductNotice error={error} />
          <div className="product-actions">
            <ProductButton styleType="secondary" onClick={close} data-initial-focus disabled={busy}>Cancel</ProductButton>
            <ProductButton styleType="danger" onClick={onDelete} disabled={busy}>
              {busy ? 'Deleting…' : multiple ? 'Delete files' : 'Delete file'}
            </ProductButton>
          </div>
        </>
      )}
    </WorkspaceDialog>
  );
}

function FileTable({ files, canDelete, selected, setSelected, onPreview, onDelete }) {
  const date = useProductDate();
  const allSelected = files.every(file => selected.has(file.id));
  function toggle(file) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(file.id)) next.delete(file.id);
      else next.add(file.id);
      return next;
    });
  }
  return (
    <div className="workspace-file-table-wrap">
      <table className="workspace-file-table" aria-label="Workspace attachments">
        <thead>
          <tr>
            {canDelete && <th scope="col" className="workspace-file-check"><input type="checkbox" aria-label="Select all files on this page"
              checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(files.map(file => file.id)))} /></th>}
            <th scope="col">Name</th>
            <th scope="col" className="workspace-file-info">Submitted</th>
            <th scope="col" className="workspace-file-info">Size</th>
            <th scope="col"><span className="workspace-file-visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {files.map(file => {
            const Icon = fileIcons[file.kind] ?? File;
            return (
              <tr key={file.id}>
                {canDelete && <td className="workspace-file-check"><input type="checkbox" checked={selected.has(file.id)} aria-label={`Select ${file.name}`} onChange={() => toggle(file)} /></td>}
                <td>
                  <div className="workspace-file-name">
                    <span className="product-icon-tile" data-color={file.kind === 'image' ? 'mint' : 'lavender'}><Icon size={17} aria-hidden="true" /></span>
                    <div><button type="button" className="workspace-file-title" onClick={() => onPreview(file)}>{file.name}</button>
                      <small>{file.formName}<span className="workspace-file-mobile"> · {formatBytes(file.size)}</span></small>
                    </div>
                  </div>
                </td>
                <td className="workspace-file-info"><time dateTime={file.createdAt}>{date(file.createdAt)}</time></td>
                <td className="workspace-file-info">{formatBytes(file.size)}</td>
                <td><div className="workspace-file-actions">
                  <button type="button" className="product-icon-button workspace-file-action workspace-file-preview-button" aria-label={`Preview ${file.name}`} title={`Preview ${file.name}`} onClick={() => onPreview(file)}><Eye size={17} aria-hidden="true" /></button>
                  <DownloadFile file={file} compact />
                  {canDelete && <button type="button" className="product-icon-button workspace-file-action" aria-label={`Delete ${file.name}`} title={`Delete ${file.name}`} onClick={() => onDelete([file])}><Trash2 size={17} aria-hidden="true" /></button>}
                </div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function WorkspaceFiles({ session, onChanged }) {
  const workspace = session.workspace;
  const canDelete = workspace.canManageForms;
  const location = useLocation();
  const navigate = useNavigate();
  const storedView = location.state?.fileManagerView;
  const filters = storedView?.workspaceId === workspace.id && storedView?.userId === session.user.id ? storedView.filters : initialFilters;
  const [search, setSearch] = useState(filters.q);
  const [summary, setSummary] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [preview, setPreview] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [notice, setNotice] = useState('');
  const action = useProductAction();
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  const { data, loading, error, reload } = useProductResource(`/workspace/files?${query}`, workspace.id);
  const shownSummary = data ?? (summary?.workspaceId === workspace.id ? summary : null);
  const storage = shownSummary?.storage ?? { used: workspace.attachmentStorageUsed, limit: workspace.attachmentStorageLimit };
  const forms = shownSummary?.forms ?? [];
  const selectedFiles = data?.files.filter(file => selected.has(file.id)) ?? [];
  const filtered = Boolean(filters.q || filters.form || filters.kind);

  useEffect(() => {
    if (data) setSummary({ workspaceId: workspace.id, forms: data.forms, storage: data.storage });
  }, [data, workspace.id]);

  function rememberFilters(next) {
    const { pathname, search: queryString, hash, state } = location;
    navigate({ pathname, search: queryString, hash }, {
      replace: true,
      preventScrollReset: true,
      state: { ...state, fileManagerView: { workspaceId: workspace.id, userId: session.user.id, filters: next } },
    });
  }

  function changeFilters(next) {
    rememberFilters({ ...filters, offset: 0, ...next });
    setSelected(new Set());
    setNotice('');
  }

  function showDelete(files) {
    action.clearError();
    setPendingDelete(files);
  }

  function remove() {
    const ids = pendingDelete.map(file => file.id);
    void action.run(async () => {
      const result = ids.length === 1
        ? await productApi(filePath(pendingDelete[0]), { method: 'DELETE' })
        : await productApi('/workspace/files/delete', { method: 'POST', body: { ids } });
      setPendingDelete(null);
      setSelected(new Set());
      setNotice(result.deleted === 1 ? 'File deleted.' : `${result.deleted} files deleted.`);
      if (data.offset > 0 && data.files.length === ids.length) {
        rememberFilters({ ...filters, offset: Math.max(0, data.offset - data.limit) });
      } else reload();
      onChanged?.();
    });
  }

  return (
    <>
      <ProductSectionHeader title="File manager">Browse attachments across your forms and manage workspace storage.</ProductSectionHeader>
      <StorageSummary storage={storage} session={session} />
      <section className="product-panel workspace-files-panel" aria-labelledby="workspace-files-heading">
        <h2 id="workspace-files-heading">Attachments</h2>
        <div className="workspace-file-filters">
          <form className="workspace-file-search" onSubmit={event => { event.preventDefault(); changeFilters({ q: search.trim() }); }}>
            <label className="product-search"><Search size={17} aria-hidden="true" /><input type="search" value={search} maxLength={160}
              onChange={event => { setSearch(event.target.value); if (!event.target.value && filters.q) changeFilters({ q: '' }); }}
              aria-label="Search filenames and forms" placeholder="Search filenames and forms" /></label>
            <ProductButton type="submit" styleType="secondary">Search</ProductButton>
          </form>
          <div className="workspace-file-filter-selects">
            <label>Form<SelectField value={filters.form} onValueChange={form => changeFilters({ form })}
              options={[{ value: '', label: 'All forms' }, ...forms.map(({ id, name }) => ({ value: id, label: name }))]} /></label>
            <label>Type<SelectField value={filters.kind} onValueChange={kind => changeFilters({ kind })} options={[
              { value: '', label: 'All files' }, { value: 'image', label: 'Images' },
              { value: 'document', label: 'Documents' }, { value: 'other', label: 'Other' },
            ]} /></label>
            <label>Sort<SelectField value={filters.sort} onValueChange={sort => changeFilters({ sort })} options={[
              { value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' },
              { value: 'name', label: 'Name' }, { value: 'largest', label: 'Largest first' },
            ]} /></label>
          </div>
        </div>
        <ProductNotice error={error}>{notice}</ProductNotice>
        {loading && <ProductLoading label="Loading files…" />}
        {error && <ProductButton styleType="secondary" onClick={reload}>Reload files</ProductButton>}
        {data && !data.files.length && (
          <ProductEmpty icon={File} heading={filtered ? 'No matching files' : 'No attachments yet'}
            action={filtered ? <ProductButton styleType="secondary" onClick={() => { setSearch(''); changeFilters(initialFilters); }}>Clear filters</ProductButton> : undefined}>
            {filtered ? 'Try a different search or choose another form or file type.' : 'Files submitted through your forms will appear here.'}
          </ProductEmpty>
        )}
        {data?.files.length > 0 && (
          <>
            <div className="workspace-file-list-actions">
              <p>{data.total === 1 ? '1 file' : `${data.total.toLocaleString()} files`}</p>
              {canDelete && selectedFiles.length > 0 && <ProductButton styleType="danger" onClick={() => showDelete(selectedFiles)}><Trash2 size={16} aria-hidden="true" /> Delete selected ({selectedFiles.length})</ProductButton>}
            </div>
            <FileTable files={data.files} canDelete={canDelete} selected={selected} setSelected={setSelected} onPreview={setPreview} onDelete={showDelete} />
          </>
        )}
        {data && (data.offset > 0 || data.total > data.limit) && (
          <div className="workspace-file-pagination">
            <p>{data.files.length ? `${data.offset + 1}–${data.offset + data.files.length} of ${data.total}` : 'No files on this page'}</p>
            <div className="product-actions">
              <ProductButton styleType="secondary" disabled={data.offset === 0} onClick={() => changeFilters({ offset: Math.max(0, data.offset - data.limit) })}>Previous</ProductButton>
              <ProductButton styleType="secondary" disabled={data.offset + data.limit >= data.total} onClick={() => changeFilters({ offset: data.offset + data.limit })}>Next</ProductButton>
            </div>
          </div>
        )}
      </section>
      {preview && <FilePreview file={preview} files={data?.files} onSelect={setPreview} workspaceId={workspace.id} onClose={() => setPreview(null)} />}
      {pendingDelete && <DeleteFilesDialog files={pendingDelete} busy={action.busy} error={action.error} onClose={() => setPendingDelete(null)} onDelete={remove} />}
    </>
  );
}
