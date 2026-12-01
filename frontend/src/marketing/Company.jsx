import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowUpRight, BookOpen, CheckCircle2, CircleHelp, Mail, MessageSquarePlus, RefreshCw, ShieldAlert } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { policies } from '../content/policies.js';
import { statusPageUrl, xProfile } from '../content/public-brand.js';
import { userJotPortal } from '../userjot.js';
import ProviderLink from '../ProviderLink.jsx';
import SelectField from '../SelectField.jsx';
import { PageIntro } from './Catalog.jsx';
import { Faq } from './Home.jsx';
import { usePageTitle } from './PublicLayout.jsx';

const companyCards = [
  [BookOpen, 'Documentation', 'Find setup steps, supported fields, and integration examples.', '/docs', 'step-pink'],
  [CircleHelp, 'Troubleshoot a form', 'Check form keys, allowed origins, delivery, and submission errors.', '/docs/troubleshooting', 'step-mint'],
  [Mail, 'Contact support', 'Get help with a workspace, a form, or billing.', '/contact?type=support', 'step-yellow'],
  [MessageSquarePlus, 'Submit feedback', 'Tell us what you’d like to see in Forms4Web.', '/feedback', 'step-pink'],
  [Activity, 'Service status', 'Check current service health and availability history.', '/status', 'step-mint'],
  [ShieldAlert, 'Report abuse', 'Flag a suspicious form or another misuse of the service.', '/report-abuse', 'step-yellow'],
];

const formDetails = {
  contact: { title: 'Contact us', summary: 'Ask about Forms4Web, your account, or billing.', label: 'Send message', sent: 'We’ve received your message.', subject: 'Subject', message: 'How can we help?' },
  support: { title: 'Contact support', summary: 'Open a conversation with the Forms4Web team in UserJot.' },
  feedback: { title: 'Submit feedback', summary: 'Tell us what you were trying to do and what would make it easier.', label: 'Send feedback', sent: 'We’ve received your feedback.', subject: 'Feedback title', message: 'Describe your idea or experience' },
  abuse: { title: 'Report abuse', summary: 'Tell us where you saw suspected misuse and what happened.', label: 'Send abuse report', sent: 'We’ve received your report.', subject: 'Report title', message: 'Describe the issue' },
  privacy: { title: 'Send a privacy request', summary: 'Ask about your account data, the privacy policy, or a processing agreement.', label: 'Send privacy request', sent: 'We’ve received your privacy request.', subject: 'Request title', message: 'How can we help?' },
  starter: { title: 'Apply for Starter', summary: 'Starter costs $49 per year for eligible students, early-stage teams, and nonprofits. Tell us about your project so we can review your application.', label: 'Send application', sent: 'We’ve received your Starter application.', subject: 'Starter application', message: 'Tell us about your project' },
};

export function Help() {
  usePageTitle('Help and support', 'Find Forms4Web documentation, troubleshoot your form, or contact support.');
  return <>
    <PageIntro title="How can we help?" summary="Find an answer, contact support, or tell us what you’d like to see next." />
    <div className="wrap page-body">
      <div className="catalog-grid">{companyCards.map(([Icon, title, summary, href, tone]) => <ProviderLink key={href} className="catalog-card" to={href}><span className={`step-icon ${tone}`}><Icon aria-hidden="true" /></span><h2>{title}</h2><p>{summary}</p></ProviderLink>)}</div>
      <section className="pricing-faq"><h2>Common questions</h2><Faq /></section>
    </div>
  </>;
}

function PublicSupport({ topicPicker }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function openSupport() {
    setBusy(true);
    setFailed(false);
    try {
      const { openUserJotWidget } = await import('../product/WorkspaceUserJot.jsx');
      await openUserJotWidget({ to: 'messages' });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="site-form">
    {topicPicker}
    {failed && <p role="alert" className="form-error">UserJot is temporarily unavailable. Try opening support again.</p>}
    <button type="button" className="button button-yellow" disabled={busy} onClick={openSupport}>
      {busy ? 'Opening UserJot…' : failed ? 'Try again' : 'Open support in UserJot'}
    </button>
  </div>;
}

export function CompanyForm({ type }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('type');
  const topic = type === 'contact' && ['privacy', 'starter', 'support'].includes(selected) ? selected : type;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const receiptHeading = useRef(null);
  const nameInput = useRef(null);
  const receivedRequest = useRef(false);
  const detail = formDetails[topic];
  const hostedFeedback = type === 'feedback' && userJotPortal;
  const summary = hostedFeedback ? 'Share feedback, request features, and see what’s planned for Forms4Web.' : detail.summary;
  usePageTitle(detail.title, summary);
  useEffect(() => {
    if (receipt?.topic === topic) {
      receivedRequest.current = true;
      receiptHeading.current?.focus();
    } else if (receivedRequest.current) {
      nameInput.current?.focus();
    }
  }, [receipt, topic]);

  function changeTopic(topic) {
    const next = new URLSearchParams(params);
    if (topic === 'contact') next.delete('type');
    else next.set('type', topic);
    setParams(next, { replace: true });
    setError('');
    setReceipt(null);
  }

  const topicPicker = type === 'contact' && <label>Topic<SelectField name="topic" value={topic} onValueChange={changeTopic} options={[
    { value: 'contact', label: 'General question' }, { value: 'support', label: 'Support' },
    { value: 'privacy', label: 'Privacy request' }, { value: 'starter', label: 'Starter application' },
  ]} /></label>;

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    const { topic: ignored, considerForBoard, ...request } = fields;
    const payload = { ...request, type: topic };
    if (topic === 'feedback') payload.considerForBoard = considerForBoard === 'yes';
    if (!payload.website) delete payload.website;
    setPending(true);
    setError('');
    setReceipt(null);
    try {
      const response = await fetch('/api/support', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok !== true) throw new Error(result?.message || result?.error || 'We couldn’t send your request. Please try again.');
      setReceipt({ topic, message: detail.sent, id: result.id || result.requestId });
      form.reset();
    } catch (failure) {
      setError(failure.message === 'Failed to fetch' ? 'The service is currently unreachable. Please try again.' : failure.message);
    } finally {
      setPending(false);
    }
  }

  return <>
    <PageIntro title={detail.title} summary={summary}>
      {hostedFeedback ? <>
        <a className="button button-yellow" href={hostedFeedback.feedback} target="_blank" rel="noreferrer">Public feedback on UserJot <ArrowUpRight size={17} aria-hidden="true" /></a>
        <a className="button button-white" href={hostedFeedback.roadmap} target="_blank" rel="noreferrer">View roadmap <ArrowUpRight size={17} aria-hidden="true" /></a>
      </> : type === 'feedback' && <Link className="button button-white" to="/feedback/board">View feedback board</Link>}
    </PageIntro>
    <div className="wrap page-body"><div className="form-panel">
      {hostedFeedback && <div className="feedback-private-intro">
        <h2>Send private feedback</h2>
        <p>Use this form to reach the Forms4Web team directly.</p>
      </div>}
      {topic === 'support' ? <PublicSupport topicPicker={topicPicker} /> : receipt?.topic === topic ? <div className="form-success"><CheckCircle2 aria-hidden="true" /><h2 ref={receiptHeading} tabIndex={-1}>{receipt.message}</h2>{receipt.id && <p>Reference {receipt.id}</p>}<button type="button" onClick={() => setReceipt(null)} className="button button-white button-small">Send another request</button></div> : <form className="site-form" onSubmit={submit}>
        {topicPicker}
        <div className="field-grid"><label>Name<input ref={nameInput} type="text" name="name" autoComplete="name" required maxLength={100} /></label><label>Email<input type="email" name="email" autoComplete="email" required maxLength={254} aria-describedby={topic === 'starter' ? 'starter-email-hint' : undefined} /></label></div>
        {topic === 'starter' ? <><p id="starter-email-hint">If you have a workspace, use the email address you sign in with.</p><input type="hidden" name="subject" value={detail.subject} /></> : <label>{detail.subject}<input type="text" name="subject" required maxLength={150} /></label>}
        {(topic === 'abuse' || topic === 'starter') && <label>{topic === 'abuse' ? 'Form or site URL' : 'Project website (optional)'}<input type="url" name="website" required={topic === 'abuse'} maxLength={500} placeholder="https://example.com/contact" /></label>}
        <label>{detail.message}<textarea name="message" required rows="6" minLength={5} maxLength={4000} /></label>
        {topic === 'feedback' && <label className="feedback-consent"><input name="considerForBoard" type="checkbox" value="yes" /><span>Allow Forms4Web to consider an edited summary for its on-site board. The team may publish that summary without your contact details.</span></label>}
        <div hidden><label>Leave empty<input name="botcheck" tabIndex={-1} autoComplete="off" /></label></div>
        {error && <p role="alert" className="form-error">{error}</p>}
        <button type="submit" className="button button-yellow" disabled={pending}>{pending ? 'Sending…' : detail.label}</button>
      </form>}
      {hostedFeedback && <Link className="text-link feedback-on-site" to="/feedback/board">See ideas published on this site</Link>}
    </div></div>
  </>;
}

function humanStatus(status) {
  return ({ operational: 'Operational', healthy: 'Operational', degraded: 'Degraded', outage: 'Outage', unavailable: 'Unavailable', not_configured: 'Not configured', 'not-configured': 'Not configured', disabled: 'Disabled' })[status] || String(status || 'Unknown').replaceAll('_', ' ');
}

function FormatDate({ value }) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)}</time>;
}

function StatusHistory({ history, checkedAt }) {
  const lastDay = checkedAt ? new Date(checkedAt.slice(0, 10) + 'T00:00:00Z') : null;
  if (!history?.length || !lastDay || Number.isNaN(lastDay.getTime())) return <p>No service history is available yet.</p>;
  const observed = new Map(history.map(record => [record.date, record]));
  const days = Array.from({ length: 90 }, (_, index) => {
    const day = new Date(lastDay);
    day.setUTCDate(day.getUTCDate() + index - 89);
    const date = day.toISOString().slice(0, 10);
    return { date, ...observed.get(date) };
  });
  return <>
    <p>Recent checks of the running service. Days without a recorded check appear in gray.</p>
    <div className="status-days" aria-hidden="true">{days.map(day => <span key={day.date} data-state={day.status} title={`${day.date} · ${day.status ? humanStatus(day.status) : 'No observations'}`} />)}</div>
    <details className="status-history-details"><summary>View recorded checks by day</summary><ul>{[...history].reverse().map(day => <li key={day.date}><time dateTime={day.date}>{day.date}</time><span>{humanStatus(day.status)} · {day.observedChecks} {day.observedChecks === 1 ? 'check' : 'checks'}{day.degradedChecks ? `, ${day.degradedChecks} degraded` : ''}</span></li>)}</ul></details>
  </>;
}

export function Status() {
  const [result, setResult] = useState(null);
  const [state, setState] = useState('loading');
  usePageTitle('Service status', 'See the latest Forms4Web health check.');

  const refresh = useCallback(async (signal) => {
    setState('loading');
    try {
      const response = await fetch('/api/status', { cache: 'no-store', signal });
      if (!response.ok) throw new Error('Health check unavailable');
      setResult(await response.json());
      setState('ready');
    } catch (error) {
      if (error.name !== 'AbortError') setState('failed');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const status = result?.status;
  return <>
    <PageIntro title="Service status" summary="Current health for Forms4Web and the services it uses.">
      {statusPageUrl && <a className="button button-white" href={statusPageUrl}>Independent availability history</a>}
    </PageIntro>
    <div className="wrap page-body status-page">
      <div className="status-banner" data-state={state === 'failed' ? 'unavailable' : status}><Activity aria-hidden="true" /><div role="status"><h2>{state === 'failed' ? 'Status is currently unavailable' : state === 'loading' ? 'Checking service health' : humanStatus(status)}</h2>{result?.checkedAt && <p>Last successful check <FormatDate value={result.checkedAt} /></p>}</div><button className="button button-white button-small" type="button" aria-disabled={state === 'loading'} onClick={() => { if (state !== 'loading') void refresh(); }}><RefreshCw size={16} aria-hidden="true" /> Refresh</button></div>
      {result?.services?.length > 0 && <section className="status-group"><h2>Services</h2><ul>{result.services.map(service => <li key={service.id}><span>{service.name}</span><span className="service-state" data-state={service.status}><i aria-hidden="true" />{humanStatus(service.status)}</span></li>)}</ul></section>}
      <section className="status-group"><h2>Last 90 days</h2><StatusHistory history={result?.history} checkedAt={result?.checkedAt} /></section>
    </div>
  </>;
}

export function PolicyPage({ policy }) {
  const { title, summary, sections, links, publication } = policies[policy];
  usePageTitle(title, summary);
  return <>
    <PageIntro title={title} summary={summary} />
    <div className="wrap page-body article-body prose">
      {publication ? <p className="policy-publication">{publication.operator} · Effective <time dateTime={publication.effectiveDate}>{publication.effectiveDate}</time></p>
        : <p className="policy-note">Draft for launch review. Confirm operator details and deployment terms before publication.</p>}
      {sections.map(([name, body]) => <section className="article-section" key={name}><h2>{name}</h2><p>{body}</p></section>)}
      <div className="article-actions">{links.map(([name, href]) => href.startsWith('/')
        ? <Link className="text-link" to={href} key={href}>{name}</Link>
        : <a className="text-link" href={href} key={href}>{name}</a>)}</div>
    </div>
  </>;
}

export function Updates() {
  usePageTitle('Updates and social', 'Find service updates and the Forms4Web feedback channel.');
  return <>
    <PageIntro title="Updates and social" summary="Read new guides, check service updates, or send feedback to Forms4Web." />
    <div className="wrap page-body"><div className="catalog-grid">
      <Link className="catalog-card" to="/blog"><h2>Read the blog</h2><p>Browse recent forms and integration guides.</p></Link>
      <ProviderLink className="catalog-card" to="/status"><h2>Service status</h2><p>See the latest health checks.</p></ProviderLink>
      <Link className="catalog-card" to="/feedback"><h2>Send feedback</h2><p>Tell us what would make the service work better for you.</p></Link>
      {userJotPortal && <a href={userJotPortal.updates} className="catalog-card" target="_blank" rel="noreferrer"><h2>Product changelog</h2><p>See what has changed in Forms4Web.</p></a>}
      {xProfile && <a href={xProfile.url} className="catalog-card" target="_blank" rel="noreferrer"><h2>Follow on X</h2><p>@{xProfile.handle}</p></a>}
    </div></div>
  </>;
}
