import { MessageSquarePlus, ThumbsUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import ProviderLink from '../ProviderLink.jsx';
import { useToast } from '../product/Toast';
import { PageIntro } from './Catalog.jsx';
import { usePageTitle } from './PublicLayout.jsx';
import './feedback-board.css';

const summary = 'See approved ideas for Forms4Web, follow their progress, and vote for improvements you would use.';
const labels = { all: 'All ideas', open: 'Open', planned: 'Planned', in_progress: 'In progress', shipped: 'Shipped' };

async function boardRequest(path, options) {
  const result = await fetch(`/api/feedback/ideas${path}`, options);
  const body = await result.json().catch(() => null);
  if (!result.ok || !body) {
    const error = new Error(body?.error || 'The feedback board is temporarily unavailable.');
    error.status = result.status;
    throw error;
  }
  return body;
}

export default function FeedbackBoard() {
  const toast = useToast();
  usePageTitle('Feedback board', summary);
  const [status, setStatus] = useState('all');
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [ideas, setIdeas] = useState([]);
  const [canVote, setCanVote] = useState(false);
  const [nextOffset, setNextOffset] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingVotes, setPendingVotes] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const query = new URLSearchParams({ offset, status });
    void boardRequest(`?${query}`, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setIdeas((previous) => offset === 0 ? result.ideas : previous.concat(result.ideas.filter(idea => !previous.some(listed => listed.id === idea.id))));
        setCanVote(result.canVote);
        setNextOffset(result.nextOffset);
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setError('Could not load the feedback board.');
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [offset, retry, status]);

  function selectStatus(nextStatus) {
    if (status === nextStatus) return;
    setIdeas([]);
    setOffset(0);
    setNextOffset(null);
    setLoading(true);
    setStatus(nextStatus);
  }

  async function castVote(idea) {
    if (!canVote || pendingVotes.includes(idea.id)) return;
    setPendingVotes((pending) => [...pending, idea.id]);
    try {
      const vote = await boardRequest(`/${idea.id}/vote`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voted: !idea.voted }),
      });
      setIdeas((current) => current.map((entry) => entry.id === idea.id ? { ...entry, ...vote } : entry));
      toast.success(vote.voted ? 'Vote added.' : 'Vote removed.');
    } catch (failure) {
      if (failure.status === 401) setCanVote(false);
      toast.error(failure);
    } finally {
      setPendingVotes((pending) => pending.filter((ideaId) => ideaId !== idea.id));
    }
  }

  return <>
    <PageIntro title="Feedback board" summary={summary}>
      <ProviderLink className="button button-yellow" to="/feedback"><MessageSquarePlus size={18} aria-hidden="true" /> Suggest an idea</ProviderLink>
      {!canVote && !loading && <ProviderLink className="button button-white" to="/app/login?next=feedback-board">Sign in to vote</ProviderLink>}
    </PageIntro>
    <section className="wrap page-body feedback-board" aria-label="Approved ideas">
      <div className="tab-choices feedback-filters" aria-label="Idea status" role="group">
        {Object.entries(labels).map(([value, label]) => <button key={value} type="button" aria-pressed={status === value} onClick={() => selectStatus(value)}>{label}</button>)}
      </div>
      {error && <div className="feedback-board-message" role="alert"><p>{error}</p><button type="button" className="button button-white button-small" onClick={() => setRetry(retry + 1)}>Refresh ideas</button></div>}
      {loading && <p className="feedback-board-message" role="status">Loading ideas…</p>}
      {!loading && !error && ideas.length === 0 && <p className="feedback-board-message">{status === 'all' ? 'No ideas have been approved for publication yet.' : `No ideas are marked ${labels[status].toLowerCase()}.`}</p>}
      <ul className="feedback-ideas">
        {ideas.map((idea) => <li className="feedback-idea" key={idea.id}>
          <div className="feedback-idea-content">
            <span className="feedback-idea-status" data-status={idea.status}>{labels[idea.status]}</span>
            <h2>{idea.title}</h2>
            <p>{idea.summary}</p>
          </div>
          {canVote ? <button type="button" className="feedback-vote" aria-label={`Vote for ${idea.title}`} aria-describedby={`feedback-votes-${idea.id}`} aria-pressed={idea.voted} aria-disabled={pendingVotes.includes(idea.id)} onClick={() => { void castVote(idea); }}>
            <ThumbsUp size={19} aria-hidden="true" /><span aria-hidden="true">{idea.votes}</span>
            <span id={`feedback-votes-${idea.id}`} hidden>{idea.votes} {idea.votes === 1 ? 'vote' : 'votes'}</span>
          </button> : <p className="feedback-vote-count"><ThumbsUp size={17} aria-hidden="true" /> {idea.votes} {idea.votes === 1 ? 'vote' : 'votes'}</p>}
        </li>)}
      </ul>
      {nextOffset !== null && <button type="button" className="button button-white button-small feedback-more" aria-disabled={loading} onClick={() => { if (!loading) setOffset(nextOffset); }}>Load more ideas</button>}
    </section>
  </>;
}
