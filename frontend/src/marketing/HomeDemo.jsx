import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Inbox, Send } from 'lucide-react';
import ProviderLink from '../ProviderLink.jsx';

const sample = {
  name: 'Sample visitor',
  message: 'Hi! I’d like to learn more about your services.',
};

export default function HomeDemo() {
  const [submission, setSubmission] = useState(null);
  const [checkingInbox, setCheckingInbox] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [inboxError, setInboxError] = useState(false);
  const inboxRequest = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    inboxRequest.current = controller;

    async function loadInbox() {
      try {
        const response = await fetch('/api/demo', { signal: controller.signal });
        if (!response.ok) throw new Error('Could not load demo inbox');
        const data = await response.json();
        if (!controller.signal.aborted) setSubmission(data.submission);
      } catch {
        if (!controller.signal.aborted) setInboxError(true);
      } finally {
        if (!controller.signal.aborted) setCheckingInbox(false);
      }
    }

    void loadInbox();
    return () => controller.abort();
  }, []);

  async function send(event) {
    event.preventDefault();
    if (sending) return;
    const { name, message } = Object.fromEntries(new FormData(event.currentTarget));
    inboxRequest.current?.abort();
    setCheckingInbox(false);
    setSending(true);
    setError('');

    try {
      const response = await fetch('/api/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, message }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || 'Could not send the test submission. Try again.');
        return;
      }
      setSubmission(data.submission);
      setInboxError(false);
    } catch {
      setError('Could not reach the demo server. Try again.');
    } finally {
      setSending(false);
    }
  }

  return <>
    <div className="demo-grid">
      <form aria-label="Sample contact form" className="demo-form" onSubmit={send}>
        <h3>Contact form</h3>
        <label>Name<input name="name" defaultValue={sample.name} maxLength={80} autoComplete="off" required /></label>
        <label>Message<textarea name="message" defaultValue={sample.message} maxLength={500} rows={3} required /></label>
        <button type="submit" className="example-send" disabled={sending}><Send size={16} aria-hidden="true" />{sending ? 'Sending…' : 'Send test submission'}</button>
        {error && <p className="demo-error" role="alert">{error}</p>}
      </form>
      <div className="demo-inbox" aria-labelledby="demo-inbox-title">
        <h3 id="demo-inbox-title"><Inbox size={17} aria-hidden="true" /> Demo inbox</h3>
        <div className="demo-inbox-content" aria-live="polite" aria-atomic="true">
          {submission ? <article className="demo-message">
            <p className="demo-received"><Check size={15} aria-hidden="true" /> Submission received</p>
            <strong>{submission.name}</strong>
            <p className="demo-text">{submission.message}</p>
            <div className="demo-receipt"><time dateTime={submission.receivedAt}>{new Date(submission.receivedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time><code title={submission.id}>{submission.id.slice(0, 8)}</code></div>
          </article> : <div className="demo-empty">
            <Inbox size={24} aria-hidden="true" />
            <p>{checkingInbox ? 'Checking for a previous submission…' : inboxError ? 'Could not load the inbox. Send a test submission to try again.' : 'Send the form to see the server receipt here.'}</p>
          </div>}
        </div>
      </div>
    </div>
    <div className="example-footer"><span>Use sample data. Receipts expire after 15 minutes.</span><ProviderLink to="/app/new">Set up email delivery <ArrowUpRight size={15} aria-hidden="true" /></ProviderLink></div>
  </>;
}
