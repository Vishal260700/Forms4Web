import { BookOpen, ChevronRight, ClipboardList, Code2, FileText, Inbox, LifeBuoy, ShieldAlert } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { workspaceBillingPath } from './billing-workspace';
import { ProductButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate, useProductTimeZone } from './components';
import { useToast } from './Toast';
import './workspace-dashboard.css';

// Activity buckets are already local calendar dates. Keep their labels on those dates.
const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const longMonthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeZone: 'UTC' });
const usageResetDate = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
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
  const peak = Math.max(0, ...points.map(({ submissions, spam }) => Math.max(submissions, spam)));
  const tickStep = Math.max(1, Math.ceil(peak / 4));
  const scale = tickStep * 4;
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
      <div className="workspace-chart-plot">
        <div className="workspace-chart-scale" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(step => <span key={step}>{wholeNumber.format(step * tickStep)}</span>)}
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
                  <span aria-hidden="true" data-empty={!submissions || undefined} style={{ '--bar-height': `${(submissions / scale) * 100}%` }} />
                  <span aria-hidden="true" data-empty={!spam || undefined} style={{ '--bar-height': `${(spam / scale) * 100}%` }} />
                </button>
                {(index === last || (index % labelInterval === 0 && index <= last - labelInterval)) && <small aria-hidden="true">{bucketName.format(date)}</small>}
              </div>
            ))}
          </div>
        </div>
      </div>
      {peak === 0 && <p className="workspace-chart-empty">No submissions or blocked spam in this range.</p>}
      <details className="workspace-chart-data">
        <summary>{daily ? 'View daily totals' : 'View monthly totals'}</summary>
        <table aria-label={daily ? 'Daily submission totals' : 'Monthly submission totals'}>
          <thead><tr><th scope="col">{daily ? 'Date' : 'Month'}</th><th scope="col">Submissions</th><th scope="col">Spam blocked</th></tr></thead>
          <tbody>{points.map(({ key, date, submissions, spam }) => <tr key={key}><th scope="row">{longBucketName.format(date)}</th><td>{wholeNumber.format(submissions)}</td><td>{wholeNumber.format(spam)}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  );
}

function SubmissionActivity({ analytics, range: { value: range, days, months }, onRange }) {
  const { data, loading } = analytics;
  const points = data && (days ? data.dailyActivity && dayBuckets(data.dailyActivity, days)
    : monthBuckets(data.activity, months, data.activityPeriod));
  return (
    <section className="product-panel workspace-activity" aria-labelledby="workspace-activity-title">
      <div className="product-panel-heading">
        <h2 id="workspace-activity-title">Submission history</h2>
        <div className="workspace-chart-range">
          <SelectField aria-label="History range" value={range} onValueChange={onRange} options={historyRanges} />
        </div>
      </div>
      {loading && <ProductLoading label="Loading submission history…" />}
      {points && <ActivityChart key={range} points={points} range={range} daily={Boolean(days)} />}
    </section>
  );
}

function DashboardStats({ workspace, totals, formCount, unavailable }) {
  const formatReset = useProductDate(usageResetDate);
  const usage = unavailable ? null : totals?.usage ?? workspace.submissionUsage;
  const limit = usage?.limit ?? 0;
  const used = usage?.used;
  const atLimit = limit > 0 && used >= limit;
  return (
    <div className="product-summary workspace-dashboard-stats">
      <section className="product-stat" data-color="blue">
        <span className="product-icon-tile"><ClipboardList size={20} aria-hidden="true" /></span>
        <h2>Forms</h2>
        <strong>{formCount === undefined ? '—' : wholeNumber.format(formCount)}</strong>
      </section>
      <section className="product-stat workspace-usage-stat" data-color="lavender" data-at-limit={atLimit || undefined}>
        <span className="product-icon-tile"><Inbox size={20} aria-hidden="true" /></span>
        <h2>Submissions this month</h2>
        <p className="workspace-usage-value"><strong>{used === undefined ? '—' : wholeNumber.format(used)}</strong>{limit > 0 && <small> of {wholeNumber.format(limit)}</small>}</p>
        {limit > 0 && <progress aria-label="Monthly submission allowance used" max={limit} value={Math.min(used, limit)} />}
        {usage?.resetsAt && <p className="workspace-usage-reset">Resets <time dateTime={usage.resetsAt}>{formatReset(usage.resetsAt)}</time></p>}
        {atLimit && workspace.role === 'owner' && workspace.plan !== 'business' && (
          <ProductLink className="workspace-usage-action" styleType="text"
            to={workspaceBillingPath('/app/billing', workspace.id, { upgrade: 'true', feature: 'submission-limit' })}>Compare plans</ProductLink>
        )}
        {atLimit && workspace.role !== 'owner' && <p className="workspace-usage-reset">Ask a workspace owner about a higher limit.</p>}
      </section>
      <section className="product-stat" data-color="mint">
        <span className="product-icon-tile"><FileText size={20} aria-hidden="true" /></span>
        <h2>Total submissions</h2>
        <strong>{totals ? wholeNumber.format(totals.totalSubmissions) : '—'}</strong>
      </section>
      <section className="product-stat" data-color="gold">
        <span className="product-icon-tile"><ShieldAlert size={20} aria-hidden="true" /></span>
        <h2>Spam blocked</h2>
        <strong>{totals ? wholeNumber.format(totals.totalSpam) : '—'}</strong>
      </section>
    </div>
  );
}

export default function WorkspaceDashboard({ workspace, formsResource, onSession, onRefresh }) {
  const timeZone = useProductTimeZone();
  const [params, setParams] = useSearchParams();
  const [lastOverview, setLastOverview] = useState(null);
  const requestedRange = params.get('range');
  const range = historyRanges.find(option => option.value === requestedRange) ?? historyRanges.at(-1);
  const query = new URLSearchParams({ workspace: workspace.id, include: 'overview', timeZone });
  if (range.days) query.set('days', range.days);
  const analytics = useProductResource(`/dashboard?${query}`, workspace.id, activityRefreshInterval);
  const toast = useToast();
  const restore = useProductAction(toast.error);
  const sessionChanged = analytics.error?.status === 401 || analytics.error?.status === 409;
  const overview = sessionChanged ? undefined : analytics.data ?? lastOverview;
  const formCount = sessionChanged ? undefined : overview?.formCount ?? formsResource.data?.forms.length;

  useEffect(() => {
    if (sessionChanged) setLastOverview(null);
    else if (analytics.data) {
      const { usage, formCount, totalSubmissions, totalSpam } = analytics.data;
      setLastOverview({ usage, formCount, totalSubmissions, totalSpam });
    }
  }, [analytics.data, sessionChanged]);

  function selectRange(value) {
    const next = new URLSearchParams(params);
    if (value === '12m') next.delete('range');
    else next.set('range', value);
    setParams(next, { preventScrollReset: true });
  }

  function reloadActivity() {
    if (analytics.error?.status === 409) {
      void restore.run(async () => {
        onSession(await productApi('/workspace/switch', { method: 'POST', body: { id: workspace.id } }));
        formsResource.reload();
        analytics.reload();
        toast.success(`Restored ${workspace.name}.`);
      });
    } else if (analytics.error?.status === 401) {
      onRefresh();
    } else {
      analytics.reload();
    }
  }
  return (
    <div className="workspace-dashboard">
      <ProductSectionHeader title="Dashboard">Track form activity and your workspace’s monthly usage.</ProductSectionHeader>
      <DashboardStats workspace={workspace} totals={overview} formCount={formCount} unavailable={sessionChanged} />
      {analytics.error && <section className="product-panel">
        <ProductNotice error={analytics.error} />
        <ProductButton styleType="secondary" disabled={restore.busy} onClick={reloadActivity}>
          {analytics.error.status === 409 ? `Restore ${workspace.name}` : analytics.error.status === 401 ? 'Sign in again' : 'Reload activity'}
        </ProductButton>
      </section>}
      {!sessionChanged && <SubmissionActivity analytics={analytics} range={range} onRange={selectRange} />}
      <section className="product-panel workspace-dashboard-links">
        <h2>Quick links</h2>
        <ul>{quickLinks.map(({ to, title, icon: Icon }) => <li key={to}><ProviderLink to={to}><Icon size={17} aria-hidden="true" /><span>{title}</span><ChevronRight size={15} aria-hidden="true" /></ProviderLink></li>)}</ul>
      </section>
    </div>
  );
}
