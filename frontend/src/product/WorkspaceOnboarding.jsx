import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ClipboardList, Globe2, Inbox, Layers3, Sparkles, UsersRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { productApi, useProductAction } from './api';
import { ProductBrand, ProductButton, ProductNotice } from './components';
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

export default function WorkspaceOnboarding({ session, onSession }) {
  const draft = session.onboarding;
  const { step } = draft;
  const index = steps.indexOf(step);
  const questionsStep = questions[step];
  const joining = session.workspace.role !== 'owner';
  const canChoosePlan = !joining && session.workspace.plan === 'free';
  const navigate = useNavigate();
  const action = useProductAction();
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
    workspace: joining ? 'Name your personal workspace' : 'Name your workspace',
    plan: canChoosePlan ? 'Choose how to get started' : 'Your workspace plan',
    ready: 'You’re ready to go',
  }[step];
  const choices = questionsStep?.choices ?? (step === 'plan' && canChoosePlan ? planChoices : null);

  return (
    <main className="workspace-onboarding">
      <header className="onboarding-header">
        <ProductBrand />
        <div className="onboarding-progress">
          <progress aria-label="Workspace setup progress" value={index + 1} max={steps.length} />
        </div>
      </header>
      <div className="onboarding-layout">
        <div className="onboarding-content" key={step}>
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {step === 'welcome' && <p>Set up your workspace for the forms and submissions you’ll manage.</p>}
          {step === 'workspace' && <p>{joining ? 'Your personal workspace is separate from the team you’re joining.' : 'You can change this name later in workspace settings.'}</p>}
          {step === 'plan' && <p>{canChoosePlan ? 'Start on Free or review a paid plan once setup is complete.' : `Your access to ${session.workspace.name} is ready.`}</p>}
          {step === 'ready' && <p>{joining ? `Open ${session.workspace.name} to get started with your team.` : 'Create a form, connect it to your site, and collect submissions in your dashboard.'}</p>}
          <form onSubmit={advance} className="onboarding-form">
            {step === 'workspace' && <label>Workspace name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>}
            {choices && (
              <fieldset className="onboarding-choices" aria-label={title}>
                {Object.entries(choices).map(([value, label]) => (
                  <label key={value}><input type="radio" name={step} value={value} checked={(choice || (step === 'plan' ? 'free' : '')) === value} onChange={() => setChoice(value)} /><span>{label}</span></label>
                ))}
              </fieldset>
            )}
            <ProductNotice error={action.error} />
            <div className="onboarding-actions">
              {index > 0 && <ProductButton disabled={action.busy} onClick={() => changeStep(steps[index - 1])} styleType="secondary"><ArrowLeft size={16} /> Back</ProductButton>}
              {questionsStep && <ProductButton disabled={action.busy} onClick={() => changeStep(steps[index + 1])} styleType="secondary">Skip</ProductButton>}
              <ProductButton type="submit" disabled={action.busy || (step === 'workspace' && !name.trim())}>
                {action.busy ? 'Saving…' : step === 'welcome' ? 'Get started' : step === 'ready' ? (canChoosePlan && draft.plan && draft.plan !== 'free' ? 'Review plans' : 'Open dashboard') : 'Continue'}
                <ArrowRight size={16} aria-hidden="true" />
              </ProductButton>
            </div>
          </form>
        </div>
        <FormMascot Icon={questionsStep?.icon} />
      </div>
    </main>
  );
}
