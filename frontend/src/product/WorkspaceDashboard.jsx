import { BookOpen, ChevronRight, ClipboardList, Code2, CreditCard, FileText, Inbox, LifeBuoy, Plus, ShieldAlert } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import { planName } from '../content/plans.js';
import { useProductResource } from './api';
import { ProductButton, ProductEmpty, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import './workspace-dashboard.css';

const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const longMonthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeZone: 'UTC' });
const resetDate = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });
const overviewDate = { dateStyle: 'medium' };
const wholeNumber = new Intl.NumberFormat();
const activityRefreshInterval = 15_000;
const historyRanges = [
  { value: '7d', label: 'Last 7 days', days: 7 },
  { value: '30d', label: 'Last 30 days', days: 30 },
  { value: '3m', label: 'Last 3 months', months: 3 },
  { value: '6m', label: 'Last 6 months', months: 6 },
  { value: '12m', label: 'Last 12 months', months: 12 },
];
const quickLinks = [
  { to: '/templates', title: 'Form templates', icon: ClipboardList },
  { to: '/docs/customizations', title: 'Form customization', icon: FileText },
  { to: '/docs/installation', title: 'Installation guides', icon: BookOpen },
  { to: '/docs/troubleshooting', title: 'Troubleshooting', icon: LifeBuoy },
  { to: '/docs/api-reference', title: 'API reference', icon: Code2 },
];

function monthBuckets(history, length, period) {
  const now = period ? new Date(`${period}-01T00:00:00Z`) : new Date();
  const byPeriod = new Map(history.map(entry => [entry.period, entry]));
  return Array.from({ length }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - length + index + 1));
    const key = date.toISOString().slice(0, 7);
    const counts = byPeriod.get(key) || { submissions: 0, spam: 0 };
    return { key, date, ...counts };
  });
}

function dayBuckets(history, length) {
  const start = Date.parse(history.start + 'T00:00:00.000Z');
  const byDate = new Map(history.days.map(entry => [entry.date, entry]));
  return Array.from({ length }, (_, index) => {
    const date = new Date(start + index * 86_400_000);
    const key = date.toISOString().slice(0, 10);
    const { submissions = 0, spam = 0 } = byDate.get(key) || {};
    return { key, date, submissions, spam };
  });
}

function ActivityChart({ points, range, daily }) {
  const frame = useRef(null);
  const buttons = useRef([]);
  const [selectedKey, setSelectedKey] = useState(null);
  const [previewKey, setPreviewKey] = useState(null);
  const max = Math.max(1, ...points.map(({ submissions, spam }) => Math.max(submissions, spam)));
  const bucketName = daily ? shortDate : monthName;
  const longBucketName = daily ? longDate : longMonthName;
  const labelInterval = points.length === 30 ? 7 : 1;
  const last = points.length - 1;
  const selected = points.find(point => point.key === selectedKey) ?? points[last];
  const preview = points.find(point => point.key === previewKey) ?? selected;

  useLayoutEffect(() => {
    const viewport = frame.current;
    viewport.scrollLeft = viewport.scrollWidth - viewport.clientWidth;
  }, []);

  function select(key) {
    setSelectedKey(key);
    setPreviewKey(null);
  }

  function navigate(event, index) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const button = buttons.current[Math.min(last, Math.max(0, next))];
    button?.focus();
  }

  return (
    <>
      <div className="workspace-chart-readout">
        <strong>{longBucketName.format(preview.date)}</strong>
        <dl className="workspace-chart-legend">
          <div><dt>Submissions</dt><dd>{wholeNumber.format(preview.submissions)}</dd></div>
          <div><dt>Spam blocked</dt><dd>{wholeNumber.format(preview.spam)}</dd></div>
        </dl>
      </div>
      <div className="workspace-chart-frame" ref={frame}>
        <div className="workspace-chart" role="group" aria-label="Submission history periods" data-range={range}
          aria-description="Use the left and right arrow keys to change periods."
          style={{ '--chart-buckets': points.length }} onPointerLeave={() => setPreviewKey(null)}>
          {points.map(({ key, date, submissions, spam }, index) => (
            <div key={key} className="workspace-chart-point">
              <button type="button" className="workspace-chart-bars" tabIndex={selected.key === key ? 0 : -1}
                ref={button => { buttons.current[index] = button; }} aria-pressed={selected.key === key}
                aria-label={`${longBucketName.format(date)}, ${wholeNumber.format(submissions)} ${submissions === 1 ? 'submission' : 'submissions'}, ${wholeNumber.format(spam)} spam blocked`}
                data-preview={preview.key === key ? '' : undefined}
                onPointerEnter={event => { if (event.pointerType === 'mouse') setPreviewKey(key); }}
                onFocus={() => select(key)} onClick={() => select(key)} onKeyDown={event => navigate(event, index)}>
                <span aria-hidden="true" style={{ '--bar-height': `${(submissions / max) * 100}%` }} />
                <span aria-hidden="true" style={{ '--bar-height': `${(spam / max) * 100}%` }} />
              </button>
              {(index === last || (index % labelInterval === 0 && index <= last - labelInterval)) && <small aria-hidden="true">{bucketName.format(date)}</small>}
            </div>
          ))}
        </div>
      </div>
      <details className="workspace-chart-data">
        <summary>{daily ? 'View daily totals' : 'View monthly totals'}</summary>
        <table>
          <thead><tr><th scope="col">{daily ? 'Date' : 'Month'}</th><th scope="col">Submissions</th><th scope="col">Spam blocked</th></tr></thead>
          <tbody>{points.map(({ key, date, submissions, spam }) => <tr key={key}><th scope="row">{longBucketName.format(date)}</th><td>{wholeNumber.format(submissions)}</td><td>{wholeNumber.format(spam)}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  );
}

function SubmissionActivity({ history, period, workspaceId }) {
  const [range, setRange] = useState('12m');
  const { days, months } = historyRanges.find(option => option.value === range);
  const daily = useProductResource(days ? `/dashboard/activity?${new URLSearchParams({ days, workspace: workspaceId })}` : null, workspaceId, activityRefreshInterval);
  const points = days ? daily.data && dayBuckets(daily.data, days) : monthBuckets(history, months, period);
  return (
    <section className="product-panel workspace-activity" aria-labelledby="workspace-activity-title">
      <div className="product-panel-heading">
        <div><h2 id="workspace-activity-title">Submission history</h2><p>{days ? 'Daily' : 'Monthly'} submissions received and spam blocked.</p></div>
        <label className="workspace-chart-range">
          <span>History range</span>
          <select value={range} onChange={event => setRange(event.target.value)}>
            {historyRanges.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {daily.loading && <ProductLoading label="Loading daily activity…" />}
      {daily.error && <><ProductNotice error={daily.error} /><ProductButton styleType="secondary" onClick={daily.reload}>Reload activity</ProductButton></>}
      {points && <ActivityChart key={range} points={points} range={range} daily={Boolean(days)} />}
    </section>
  );
}

function DashboardStats({ workspace, totals }) {
  const usage = totals?.usage ?? workspace.submissionUsage;
  const used = usage?.used ?? workspace.submissionsUsed ?? 0;
  const limit = usage?.limit ?? workspace.submissionLimit;
  return (
    <div className="product-summary workspace-dashboard-stats">
      <section className="product-stat" data-color="lavender">
        <span className="product-icon-tile"><Inbox size={20} aria-hidden="true" /></span>
        <h2>Submissions this month</h2>
        <strong>{wholeNumber.format(used)}<small> / {wholeNumber.format(limit)}</small></strong>
        <progress value={Math.min(used, limit)} max={limit} aria-label="Monthly submissions used" />
        {usage?.resetsAt && <p>Resets <time dateTime={usage.resetsAt}>{resetDate.format(new Date(usage.resetsAt))}</time></p>}
      </section>
      <section className="product-stat" data-color="mint">
        <span className="product-icon-tile"><FileText size={20} aria-hidden="true" /></span>
        <h2>Total submissions</h2>
        <strong>{totals ? wholeNumber.format(totals.totalSubmissions) : '—'}</strong>
      </section>
      <section className="product-stat" data-color="gold">
        <span className="product-icon-tile"><ShieldAlert size={20} aria-hidden="true" /></span>
        <h2>Total spam blocked</h2>
        <strong>{totals ? wholeNumber.format(totals.totalSpam) : '—'}</strong>
      </section>
    </div>
  );
}

export default function WorkspaceDashboard({ workspace, formsResource }) {
  const productDate = useProductDate(overviewDate);
  const analytics = useProductResource(`/dashboard?${new URLSearchParams({ workspace: workspace.id, include: 'overview' })}`, workspace.id, activityRefreshInterval);
  const sessionChanged = analytics.error?.status === 401 || analytics.error?.status === 409;
  const forms = sessionChanged ? undefined : analytics.data?.forms ?? formsResource.data?.forms;
  const canManage = workspace.canManageForms;
  const newForm = canManage ? <ProductLink to="/app/forms?new=true"><Plus size={19} aria-hidden="true" /> New form</ProductLink> : null;
  return (
    <div className="workspace-dashboard">
      <ProductSectionHeader title="Dashboard" action={newForm}>Track form activity and your workspace’s monthly usage.</ProductSectionHeader>
      <DashboardStats workspace={workspace} totals={analytics.data} />
      {analytics.loading && <ProductLoading label="Loading submission history…" />}
      {analytics.error && <section className="product-panel"><ProductNotice error={analytics.error} /><ProductButton styleType="secondary" onClick={analytics.reload}>Reload activity</ProductButton></section>}
      {analytics.data && <SubmissionActivity history={analytics.data.activity} period={analytics.data.usage?.period ?? workspace.submissionUsage?.period} workspaceId={workspace.id} />}
      <div className="workspace-dashboard-grid">
        <section className="product-panel product-form-list workspace-dashboard-forms" aria-labelledby="dashboard-forms-title">
          <div className="product-panel-heading"><h2 id="dashboard-forms-title">Forms overview</h2><ProductLink styleType="secondary" to="/app/forms">View all forms <ChevronRight size={16} aria-hidden="true" /></ProductLink></div>
          {!forms && !analytics.error && (analytics.loading || formsResource.loading) && <ProductLoading label="Loading forms…" />}
          {!forms && !analytics.error && formsResource.error && <><ProductNotice error={formsResource.error} /><ProductButton styleType="secondary" onClick={formsResource.reload}>Reload forms</ProductButton></>}
          {forms && (forms.length > 0 ? (
            <ul>
              {forms.slice(0, 5).map(form => (
                <li key={form.id}>
                  <span className="product-icon-tile" data-color="lavender"><FileText size={19} aria-hidden="true" /></span>
                  <div className="product-row-grow">
                    <Link className="product-record-link" to={`/app/forms/${form.id}`}>{form.name}</Link>
                    <p className="workspace-overview-form-meta">
                      {form.createdAt && <span>Created <time dateTime={form.createdAt}>{productDate(form.createdAt)}</time></span>}
                      <span>{wholeNumber.format(form.submissionCount ?? 0)} {(form.submissionCount ?? 0) === 1 ? 'submission' : 'submissions'}</span>
                    </p>
                  </div>
                  <span className="product-pill" data-state={form.active ? 'good' : 'neutral'}>{form.active ? 'Active' : 'Paused'}</span>
                  {canManage && <Link className="product-icon-button" to={`/app/forms/${form.id}/settings`} aria-label={`Manage ${form.name}`}><ChevronRight size={19} aria-hidden="true" /></Link>}
                </li>
              ))}
            </ul>
          ) : <ProductEmpty icon={ClipboardList} heading={canManage ? 'Create your first form' : 'No forms in this workspace'} action={newForm}>Connected forms will appear here.</ProductEmpty>)}
        </section>
        <div>
          <section className="product-panel workspace-dashboard-billing">
            <span className="product-icon-tile" data-color="gold"><CreditCard size={20} aria-hidden="true" /></span>
            <div><h2>Billing</h2><p>Current plan <strong>{planName(workspace.plan)}</strong></p></div>
            <ProductLink styleType="secondary" to="/app/billing">Manage billing</ProductLink>
          </section>
          <section className="product-panel workspace-dashboard-links">
            <h2>Quick links</h2>
            <ul>{quickLinks.map(({ to, title, icon: Icon }) => <li key={to}><ProviderLink to={to}><Icon size={17} aria-hidden="true" /><span>{title}</span><ChevronRight size={15} aria-hidden="true" /></ProviderLink></li>)}</ul>
          </section>
        </div>
      </div>
    </div>
  );
}
