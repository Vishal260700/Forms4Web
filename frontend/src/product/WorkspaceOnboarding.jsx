import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ClipboardList, Globe2, Inbox, Layers3, Sparkles, UsersRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductBrand, ProductButton, ProductLink } from './components';
import { useToast } from './Toast';
import './workspace-onboarding.css';

const steps = ['welcome', 'workspace', 'role', 'goal', 'source', 'volume', 'team', 'plan', 'ready'];
const questions = {
  role: { title: 'What kind of work do you do?', icon: ClipboardList, choices: {
    engineering: 'Engineering', design: 'Design', marketing: 'Marketing', operations: 'Operations', other: 'Something else',
  } },
  goal: { title: 'What will your first form do?', icon: Inbox, choices: {
    contact: 'Collect contact requests', feedback: 'Gather feedback', leads: 'Capture leads', registration: 'Handle registrations', other: 'Something else',
  } },
  source: { title: 'How did you hear about us?', icon: Globe2, choices: {
    search: 'Search engine', colleague: 'Friend or colleague', social: 'Social media', community: 'Online community', other: 'Somewhere else',
  } },
  volume: { title: 'How many submissions do you expect?', icon: Layers3, choices: {
    'under-250': 'Under 250 per month', '250-5000': '250 to 5,000 per month', 'over-5000': 'More than 5,000 per month', unsure: 'I’m still figuring it out',
  } },
  team: { title: 'How big is your team?', icon: UsersRound, choices: {
    solo: 'Just me', small: '2 to 10 people', large: '11 or more people', unsure: 'I’m still figuring it out',
  } },
};
const planChoices = {
  free: 'Start with Free',
  starter: 'Review Starter',
  pro: 'Review Pro',
  business: 'Review Agency',
};

function FormMascot({ Icon = Sparkles }) {
  return (
    <div className="onboarding-stage" aria-hidden="true">
      <span className="onboarding-orbit" />
      <span className="onboarding-sparkle onboarding-sparkle-first">✦</span>
      <span className="onboarding-sparkle onboarding-sparkle-second">✧</span>
      <span className="onboarding-shadow" />
      <div className="onboarding-mascot">
        <div className="onboarding-sheet">
          <span className="onboarding-fold" />
          <div className="onboarding-face"><span /><span /><i /></div>
          <div className="onboarding-checklist"><Check size={13} /><span /><Check size={13} /><span /></div>
        </div>
        <span className="onboarding-stamp"><Icon size={26} strokeWidth={1.6} /></span>
      </div>
    </div>
  );
}

function OnboardingLayout({ step, progress, icon, children }) {
  return <main className="workspace-onboarding">
    <header className="onboarding-header">
      <ProductBrand />
      {progress && <div className="onboarding-progress">
        <progress aria-label="Workspace setup progress" value={progress} max={steps.length} />
      </div>}
    </header>
    <div className="onboarding-layout">
      <div className="onboarding-content" key={step}>{children}</div>
      <FormMascot Icon={icon} />
    </div>
  </main>;
}

function InvitedWorkspaceOnboarding({ session, onSession }) {
  const { workspace, onboarding } = session;
  const navigate = useNavigate();
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);
  const heading = useRef(null);

  useEffect(() => { heading.current?.focus(); }, []);

  function openWorkspace() {
    void run(async () => {
      const next = await productApi('/me/onboarding', {
        method: 'PATCH', body: { revision: onboarding.revision, joinedWorkspace: workspace.id },
      });
      onSession(next);
      navigate('/app', { replace: true });
    });
  }

  return <OnboardingLayout step="joined" icon={UsersRound}>
    <h1 ref={heading} tabIndex={-1}>Welcome to {workspace.name}</h1>
    <p>{workspace.canManageForms
      ? 'You joined as a form editor. You can create forms, configure delivery, and review submissions.'
      : 'You joined with view-only access. You can browse forms, review submissions, and download attachments.'}</p>
    <div className="onboarding-actions">
      <ProductButton disabled={busy} onClick={openWorkspace}>{busy ? 'Opening…' : 'Open workspace'}<ArrowRight size={16} aria-hidden="true" /></ProductButton>
    </div>
  </OnboardingLayout>;
}

function PersonalWorkspaceOnboarding({ session, onSession }) {
  const draft = session.onboarding;
  const { step } = draft;
  const index = steps.indexOf(step);
  const questionsStep = questions[step];
  const canChoosePlan = session.workspace.plan === 'free';
  const navigate = useNavigate();
  const toast = useToast();
  const action = useProductAction(toast.error);
  const heading = useRef(null);
  const [name, setName] = useState(draft.name ?? 'Personal workspace');
  const [choice, setChoice] = useState(draft[step] ?? '');

  useEffect(() => {
    setChoice(draft[step] ?? '');
    heading.current?.focus();
  }, [step, draft]);

  function changeStep(next, fields = {}) {
    void action.run(async () => {
      const data = await productApi('/me/onboarding', {
        method: 'PATCH',
        body: { revision: draft.revision, step: next, ...fields },
      });
      onSession(data);
      if (fields.complete) toast.success('Workspace setup complete.');
      if (fields.complete && canChoosePlan && draft.plan && draft.plan !== 'free') {
        navigate('/app/billing');
      }
    });
  }

  function advance(event) {
    event.preventDefault();
    const fields = {};
    if (step === 'workspace') fields.name = name.trim();
    if (questionsStep && choice) fields[step] = choice;
    if (step === 'plan' && canChoosePlan) fields.plan = choice || 'free';
    if (step === 'ready') fields.complete = true;
    changeStep(steps[Math.min(index + 1, steps.length - 1)], fields);
  }

  const title = questionsStep?.title ?? {
    welcome: 'Welcome to Forms4Web',
    workspace: 'Name your workspace',
    plan: canChoosePlan ? 'Choose how to get started' : 'Your workspace plan',
    ready: 'You’re ready to go',
  }[step];
  const choices = questionsStep?.choices ?? (step === 'plan' && canChoosePlan ? planChoices : null);

  return (
    <OnboardingLayout step={step} progress={index + 1} icon={questionsStep?.icon}>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      {step === 'welcome' && <p>Set up your workspace for the forms and submissions you’ll manage.</p>}
      {step === 'plan' && <p>{canChoosePlan ? 'Start on Free or review a paid plan once setup is complete.' : `Your access to ${session.workspace.name} is ready.`}</p>}
      {step === 'ready' && <p>Create a form, connect it to your site, and collect submissions in your dashboard.</p>}
      <form onSubmit={advance} className="onboarding-form">
        {step === 'workspace' && <label>Workspace name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>}
        {choices && (
          <fieldset className="onboarding-choices" aria-label={title}>
            {Object.entries(choices).map(([value, label]) => (
              <label key={value}><input type="radio" name={step} value={value} checked={(choice || (step === 'plan' ? 'free' : '')) === value} onChange={() => setChoice(value)} /><span>{label}</span></label>
            ))}
          </fieldset>
        )}
        <div className="onboarding-actions">
          {index > 0 && <ProductButton disabled={action.busy} onClick={() => changeStep(steps[index - 1])} styleType="secondary"><ArrowLeft size={16} /> Back</ProductButton>}
          {questionsStep && <ProductButton disabled={action.busy} onClick={() => changeStep(steps[index + 1])} styleType="secondary">Skip</ProductButton>}
          <ProductButton type="submit" disabled={action.busy || (step === 'workspace' && !name.trim())}>
            {action.busy ? 'Saving…' : step === 'welcome' ? 'Get started' : step === 'ready' ? (canChoosePlan && draft.plan && draft.plan !== 'free' ? 'Review plans' : 'Open dashboard') : 'Continue'}
            <ArrowRight size={16} aria-hidden="true" />
          </ProductButton>
        </div>
      </form>
      {session.hasWorkspaceInvitations && <ProductLink styleType="secondary" className="onboarding-invitations-link" to="/app/invitations">View workspace invitations</ProductLink>}
    </OnboardingLayout>
  );
}

export default function WorkspaceOnboarding(props) {
  return props.session.workspace.role === 'member' ? <InvitedWorkspaceOnboarding {...props} /> : <PersonalWorkspaceOnboarding {...props} />;
}
