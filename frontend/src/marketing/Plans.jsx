import { useState } from 'react';
import { Check, CircleGauge, FileSpreadsheet, FileUp, KeyRound, MailCheck, Send, ShieldCheck, UsersRound, Webhook } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { plans, planPrice, starterApplicationHref } from '../content/plans.js';
import ProviderLink from '../ProviderLink.jsx';
import { PageIntro } from './Catalog.jsx';
import { Faq, highlights } from './Home.jsx';
import { usePageTitle } from './PublicLayout.jsx';

const commonFeatures = ['Email notifications and inbox', 'CSV export', 'Submission redirect', 'Honeypot spam filtering', 'hCaptcha'];
const rows = [
  ['Monthly submissions', plan => plan.submissions.toLocaleString('en-US')], ['Forms per workspace', () => 'Unlimited'], ['Websites', () => 'Unlimited'], ['Teammate seats', plan => plan.teammateSeats],
  ['Recipients per notification (To and CC)', plan => plan.recipients], ['Linked email addresses per workspace', plan => plan.linkedAddresses],
  ['Integration destinations per form', plan => plan.integrations],
  ['Submission history', plan => plan.submissionHistory], ['Submission storage retention', plan => plan.canRetainIndefinitely ? 'Up to 3 years or indefinitely' : 'Up to 3 years'],
  ['File attachments per submission', plan => plan.files || 'Unavailable'],
  ['Attachment storage per workspace', plan => plan.attachmentStorage || 'Unavailable'],
  ...commonFeatures.map(feature => [feature, () => true]),
  ['Domain restrictions in form settings', plan => plan.id !== 'free'],
  ['Turnstile and reCAPTCHA v2/v3', plan => plan.id !== 'free'], ['Signed webhooks', plan => plan.id !== 'free'],
  ['Google Sheets when configured', plan => plan.id !== 'free'],
  ['Notification layouts', () => '3 layouts'], ['Custom HTML notification templates', plan => Boolean(plan.apiKeys)],
  ['Remove email branding', plan => plan.apiKeys ? 'Optional add-on' : false],
  ['Additional seats, linked addresses, and attachment storage', plan => plan.apiKeys ? 'Optional add-ons' : false],
  ['Autoresponders', plan => Boolean(plan.autoresponders)], ['Submissions API keys', plan => Boolean(plan.apiKeys)],
];

const planFaq = [
  ['How are submissions counted?', 'An accepted submission counts toward the workspace’s allowance. Usage resets at the start of each UTC calendar month.'],
  ['What happens when a workspace reaches its limit?', 'The endpoint rejects additional submissions until the allowance resets or the workspace moves to a plan with a higher limit. Stored entries remain available within your plan’s submission history window.'],
  ['Who can apply for Starter?', 'Starter is an annual option for students, early-stage teams, and nonprofits. Tell us about your project to request the $49 plan. We review applications before setting up billing.'],
  ['Can I change my billing cycle later?', 'Open workspace billing to manage the active subscription. The billing portal shows the available plans and when a change will take effect.'],
  ['Do I need a card for the Free plan?', 'You can create a Free workspace with a verified email address. Payment details are collected only when you choose a paid subscription.'],
];

function PlanCard({ plan, annual }) {
  const { amount, interval } = planPrice(plan, annual);
  const cycle = annual ? 'annual' : 'monthly';
  const target = plan.id === 'free' ? '/app/new' : plan.id === 'starter' ? starterApplicationHref : `/app/billing?plan=${plan.id}&cycle=${cycle}`;
  const action = plan.id === 'free' ? 'Create a form' : plan.id === 'starter' ? 'Apply for Starter' : `Choose ${plan.name}`;
  return <article className="plan-card" data-tone={plan.tone}>
    <h2>{plan.name}</h2><p>{plan.description}</p>
    <div className="plan-price"><strong>{amount ? `$${amount}` : 'Free'}</strong>{amount > 0 && <span> / {interval}</span>}</div>
    <p className="plan-currency">{plan.id === 'starter' ? 'Annual plan by application' : amount > 0 ? 'USD per workspace' : 'No card required'}</p>
    <ProviderLink to={target} className={`button ${plan.id === 'pro' ? 'button-yellow' : 'button-white'}`}>{action}</ProviderLink>
    <ul>
      <li><Check aria-hidden="true" /> {plan.submissions.toLocaleString('en-US')} submissions per month</li>
      <li><Check aria-hidden="true" /> Unlimited forms{plan.teammateSeats > 0 && ` and ${plan.teammateSeats} teammate seats`}</li>
      <li><Check aria-hidden="true" /> {plan.submissionHistory} of inbox history</li>
      <li><Check aria-hidden="true" /> Email notifications and CSV export</li>
      <li><Check aria-hidden="true" /> {plan.id === 'free' ? 'hCaptcha support' : 'Additional CAPTCHA providers and webhooks'}</li>
      {plan.files && <><li><Check aria-hidden="true" /> {plan.files}</li><li><Check aria-hidden="true" /> Autoresponders and API keys</li></>}
    </ul>
  </article>;
}

export function Pricing() {
  const [params] = useSearchParams();
  const [annual, setAnnual] = useState(params.get('cycle') === 'annual');
  usePageTitle('Pricing', 'Compare Forms4Web plans, submission allowances, inbox history, storage retention, and team features.');
  return <>
    <PageIntro title="Plans for every kind of website" summary="Start free and add capacity, team seats, or workflow features as you need them.">
      <div className="tab-choices billing-toggle" aria-label="Billing interval"><button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>Monthly</button><button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>Annual</button></div><a className="text-link" href="#compare">Compare all features</a>
    </PageIntro>
    <div className="wrap page-body"><div className="pricing-grid">{plans.map(plan => <PlanCard key={plan.id} plan={plan} annual={annual} />)}</div>
      <section className="pricing-compare" id="compare"><h2>Compare plans</h2><div className="table-scroll" tabIndex={0} role="region" aria-label="Plan comparison"><table className="comparison-table"><thead><tr><th scope="col">Feature</th>{plans.map(plan => <th scope="col" key={plan.id}>{plan.name}</th>)}</tr></thead><tbody>{rows.map(([name, getValue]) => <tr key={name}><th scope="row">{name}</th>{plans.map(plan => { const value = getValue(plan); return <td key={plan.id}>{value === true ? <span className="included"><Check size={17} aria-hidden="true" /> Included</span> : value === false ? 'Unavailable' : value}</td>; })}</tr>)}</tbody></table></div></section>
      <section className="pricing-faq"><h2>Pricing questions</h2><Faq entries={planFaq} /></section>
    </div>
  </>;
}

const otherFeatures = [
  [FileUp, 'File attachments', 'Accept attachments on Pro and Agency. View them alongside the original submission.'],
  [MailCheck, 'Automatic replies', 'On Pro and Agency, send a configured acknowledgment when a submission passes its CAPTCHA challenge.'],
  [Webhook, 'Webhooks and notifications', 'Deliver signed events to an endpoint you own or configure a supported messaging destination.'],
  [UsersRound, 'Team access', 'On Pro and Agency, invite collaborators by email. Keep each project’s forms with the right team.'],
  [ShieldCheck, 'CAPTCHA verification', 'Use hCaptcha on any plan. Paid plans also support Cloudflare Turnstile and Google reCAPTCHA v2 and v3.'],
  [FileSpreadsheet, 'Google Sheets delivery', 'On a paid plan, link a Google account and send new submissions to a spreadsheet when the integration is configured.', '/integrations/google-sheets'],
  [Send, 'Confirmation redirects', 'Send visitors back to a thank-you page you configure after a successful submission.'],
  [CircleGauge, 'Usage and limits', 'See the workspace’s monthly acceptance count and plan limits before you publish more forms.'],
  [KeyRound, 'Access key rotation', 'Issue a fresh key from the dashboard and update your public form when you need to replace it.'],
];

export function Features() {
  usePageTitle('Features', 'Explore the Forms4Web API, inbox, access keys, email delivery, spam controls, and integrations.');
  return <>
    <PageIntro title="A form backend for the website you built" summary="Handle submissions, notifications, and spam checks while keeping control of your website’s form."><ProviderLink className="button button-yellow" to="/app/new">Create a form</ProviderLink><Link className="button button-white" to="/docs">See how it works</Link></PageIntro>
    <div className="wrap page-body"><div className="feature-grid">{[...highlights, ...otherFeatures.map(([icon, title, body, link]) => ({ icon, title, body, link }))].map(({ icon: Icon, title, body, link }, index) => <article className="feature-card" key={title}><span className={`step-icon ${['step-mint', 'step-pink', 'step-yellow'][index % 3]}`}><Icon aria-hidden="true" /></span><h2 className="feature-name">{title}</h2><p>{body}</p>{link && <Link className="text-link feature-link" to={link}>Read the setup guide</Link>}</article>)}</div></div>
    <section className="wrap bottom-cta"><div><h2>Find a plan for your forms</h2><p>Compare usage, inbox history, and workspace features.</p></div><Link className="button button-yellow" to="/pricing">Compare plans</Link></section>
  </>;
}
