import { ArrowRight, Check, Crown } from 'lucide-react';
import { useId, useState } from 'react';
import { planName, planPrice, plans, starterApplicationHref } from '../content/plans';
import { checkoutSubtotal, formatBillingAmount } from './billing-money';
import { ProductButton, ProductLink, ProductLoading, ProductNotice } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton } from './WorkspaceUserJot';
import './workspace-settings.css';

const descriptions = {
  airtable: ['Airtable delivery', 'Save each submission as a record in an Airtable table.'],
  'api-keys': ['Submissions API', 'Use scoped API keys to read form and submission data from your own services.'],
  attachments: ['File attachments', 'Accept files through your form and review them alongside each submission.'],
  autoresponder: ['Automatic replies', 'Send a custom email to people after they submit your form.'],
  autoresponders: ['Automatic replies', 'Send a custom email to people after they submit your form.'],
  captcha: ['More CAPTCHA providers', 'Choose from Cloudflare Turnstile, reCAPTCHA v2, and reCAPTCHA v3.'],
  'custom-html': ['Custom HTML email', 'Build branded submission emails from the fields in your form.'],
  'domain-restriction': ['Domain restrictions', 'Control which sites are allowed to submit to your form.'],
  discord: ['Discord delivery', 'Post a notification in your Discord channel for each submission.'],
  'email-introduction': ['Email introductions', 'Write your own message or hide the introduction in submission notifications.'],
  'email-templates': ['Pro email templates', 'Choose from the full gallery or design a custom HTML notification.'],
  'google-sheets': ['Google Sheets delivery', 'Add each accepted submission to a connected Google Sheet.'],
  'indefinite-retention': ['Indefinite submission storage', 'Keep future submissions without setting an expiry on Pro and Agency. Your plan sets the inbox history window.'],
  integrations: ['Form integrations', 'Deliver each accepted submission to a connected destination.'],
  'linked-emails': ['More linked emails', 'Verify additional recipient addresses across your workspace.'],
  notion: ['Notion delivery', 'Create a database entry in Notion for each submission.'],
  slack: ['Slack delivery', 'Post a notification in your Slack channel for each submission.'],
  'spam-history': ['Longer spam history', 'See up to 30 days of flagged submissions with a paid plan.'],
  'submission-history': ['Longer submission history', 'Get a longer window to review and export entries from your forms.'],
  'submission-limit': ['More monthly submissions', 'Compare plans with a higher monthly submission allowance.'],
  team: ['Team access', 'Invite colleagues to view submissions or help manage this workspace’s forms.'],
  telegram: ['Telegram delivery', 'Forward submissions to a Telegram chat or group.'],
  webhooks: ['Signed webhooks', 'Send submission data to an endpoint you control.'],
  'white-label': ['Email branding removal', 'Keep your submission notifications focused on your own brand.'],
};

function FeatureBenefits({ plan }) {
  return (
    <ul className="product-upgrade-benefits">
      <li><Check size={17} aria-hidden="true" />{plan.submissions.toLocaleString()} submissions per month</li>
      <li><Check size={17} aria-hidden="true" />Unlimited forms and {plan.submissionHistory} of inbox history</li>
      {plan.canRetainIndefinitely && <li><Check size={17} aria-hidden="true" />Option to keep submissions indefinitely</li>}
      {plan.integrations
        ? <li><Check size={17} aria-hidden="true" />{plan.integrations} integrations per form</li>
        : <li><Check size={17} aria-hidden="true" />Email notifications and CSV exports</li>}
      {plan.files && <li><Check size={17} aria-hidden="true" />Attachments and automatic replies</li>}
      {plan.teammateSeats > 0 && <li><Check size={17} aria-hidden="true" />{plan.teammateSeats} teammate seats and Submissions API keys</li>}
    </ul>
  );
}

export function UpgradeBadge({ id }) {
  return <span className="product-upgrade-badge" id={id}><Crown size={11} aria-hidden="true" />Upgrade</span>;
}

export function UpgradeFeatureButton({ feature, title, description, children = 'Explore plans', styleType = 'secondary', className = '', renderTrigger }) {
  const [open, setOpen] = useState(false);
  const badge = useId();
  const [featureTitle, featureDescription] = descriptions[feature] ?? ['Plan upgrade', 'Compare plans to find the allowance and tools your workspace needs.'];
  const pro = plans.find(plan => plan.id === 'pro');
  const target = new URLSearchParams({ upgrade: 'true', ...(feature ? { feature } : {}) });
  const showUpgrade = () => setOpen(true);

  return (
    <>
      <span className="product-upgrade-anchor product-upgrade-trigger">
        {renderTrigger ? renderTrigger(showUpgrade, badge) : (
          <ProductButton aria-haspopup="dialog" aria-describedby={badge} styleType={styleType} className={className} onClick={showUpgrade}>{children}</ProductButton>
        )}
        <UpgradeBadge id={badge} />
      </span>
      {open && (
        <WorkspaceDialog title={title ?? featureTitle} description={description ?? featureDescription} onClose={() => setOpen(false)}>
          {close => (
            <>
              <div className="product-feature-benefits">
                <h3><Crown size={19} aria-hidden="true" /> Included with Pro</h3>
                <FeatureBenefits plan={pro} />
              </div>
              <div className="product-actions product-upgrade-actions">
                <ProductButton styleType="secondary" onClick={close}>Maybe later</ProductButton>
                <ProductLink to={`/app/billing?${target}`} onClick={close}>Upgrade now <ArrowRight size={16} aria-hidden="true" /></ProductLink>
              </div>
            </>
          )}
        </WorkspaceDialog>
      )}
    </>
  );
}

export function SubscriptionPlanSupport({ onBeforeOpen, portalUnavailable, otherChanges }) {
  const text = portalUnavailable ? 'I need help managing my Forms4Web billing.' : 'I have a question about changing my Forms4Web plan.';
  return <p className="product-inline-note">
    {!portalUnavailable && !otherChanges && 'This subscription includes multiple products. '}
    <UserJotButton styleType="text" target={{ to: 'messages', compose: { text } }}
      onBeforeOpen={onBeforeOpen}>Contact support</UserJotButton> {portalUnavailable ? 'to manage billing.' : otherChanges ? 'for other plan changes.' : 'for plan changes.'}
  </p>;
}

export function BillingCycleSelector({ interval, onInterval, disabled = false }) {
  return <div className="product-segmented" role="group" aria-label="Billing cycle">
    <button type="button" disabled={disabled} aria-pressed={interval === 'month'} onClick={() => onInterval('monthly')}>Monthly</button>
    <button type="button" disabled={disabled} aria-pressed={interval === 'year'} onClick={() => onInterval('annual')}>Yearly</button>
  </div>;
}

export function UpgradePlansDialog({ workspace, feature, interval, onInterval, selectedPlan, canPay, busy, error, onCheckout, onPortal, onClose, invalidCapacity, portalPlanChangesRestricted, portalError, checkoutAddons, checkoutPrices, selectedAddons, agencyChange, onAgencyChange }) {
  const canManage = workspace.role === 'owner';
  const businessPlans = plans.filter(plan => plan.id !== 'starter');
  const actionUrl = '/pricing#compare';
  const featureDescription = descriptions[feature]?.[1];
  const agencyPending = agencyChange?.state === 'pending';
  const agencyAvailable = agencyChange?.state === 'ready';
  const sameCycle = agencyChange?.interval === interval;

  return (
    <WorkspaceDialog
      title="Upgrade your plan"
      description={featureDescription ?? 'Choose the submission allowance and features your workspace needs.'}
      onClose={onClose}
      size="wide"
      busy={busy}
    >
      {close => (
        <>
          <div className="product-upgrade-toolbar">
            <p>Current plan <strong>{planName(workspace.plan)}</strong></p>
            <BillingCycleSelector interval={interval} onInterval={onInterval} disabled={busy} />
          </div>
          <ProductNotice error={portalError || error} />
          {checkoutPrices.loading && <ProductLoading label="Loading current prices…" />}
          {checkoutPrices.error && <div className="product-actions">
            <ProductNotice error={checkoutPrices.error} />
            <ProductButton styleType="secondary" onClick={checkoutPrices.reload}>Retry prices</ProductButton>
          </div>}
          {checkoutAddons}
          <div className="product-upgrade-plan-grid">
            {businessPlans.map(plan => {
              const prices = checkoutPrices.data?.prices?.[plan.id];
              const advertised = planPrice(plan, interval === 'year');
              const price = canPay && plan.id !== 'free' ? prices?.[interval] : { amount: advertised.amount * 100, currency: 'usd' };
              const monthly = canPay && plan.id !== 'free' ? prices?.month : { amount: plan.monthly * 100, currency: 'usd' };
              const yearly = canPay && plan.id !== 'free' ? prices?.year : { amount: planPrice(plan, true).amount * 100, currency: 'usd' };
              const annual = interval === 'year' && price?.amount > 0;
              const annualSavings = monthly && yearly && monthly.currency === yearly.currency && Number.isSafeInteger(monthly.amount * 12)
                ? monthly.amount * 12 - yearly.amount : 0;
              const active = plan.id === workspace.plan;
              const canCheckout = plan.id !== 'free' && canPay && !workspace.hasSubscription;
              const expectedPrice = checkoutSubtotal([{ rate: price, quantity: 1 }, ...selectedAddons]);
              return (
                <section
                  className="product-panel product-billing-plan product-upgrade-plan"
                  key={plan.id}
                  data-color={plan.tone}
                  data-selected={plan.id === (selectedPlan || 'pro') || undefined}
                >
                  <h3>{plan.name}</h3>
                  <p>{plan.description}</p>
                  <div className="product-price">{price
                    ? <><strong>{formatBillingAmount(price.amount, price.currency)}</strong><span> / {plan.id === 'free' ? 'month' : interval}</span></>
                    : <p>{checkoutPrices.loading ? 'Checking price…' : 'Price unavailable'}</p>}</div>
                  {annual && <p className="product-upgrade-yearly-price">
                    Equivalent to {formatBillingAmount(Math.round(price.amount / 12), price.currency)} per month
                    {annualSavings > 0 && ` · Save ${formatBillingAmount(annualSavings, price.currency)} per year`}
                  </p>}
                  {interval === 'month' && annualSavings > 0 && <p className="product-upgrade-yearly-price">Save {formatBillingAmount(annualSavings, monthly.currency)} per year with yearly billing.</p>}
                  <FeatureBenefits plan={plan} />
                  {active && <span className="product-pill" data-state="good">Current plan</span>}
                  {!active && canCheckout && selectedAddons.length > 0 && price && <p className="product-upgrade-yearly-price">
                    {expectedPrice ? `${formatBillingAmount(expectedPrice.subtotal, expectedPrice.currency)} per ${interval} with add-ons`
                      : 'Review selected add-ons with unavailable or mismatched prices.'}
                  </p>}
                  {!active && canCheckout && <ProductButton disabled={busy || invalidCapacity || !expectedPrice}
                    onClick={() => onCheckout(plan.id, expectedPrice)}>Choose {plan.name}</ProductButton>}
                  {plan.id === 'business' && (agencyPending || (agencyAvailable && sameCycle)) && <ProductButton disabled={busy} onClick={onAgencyChange}>
                    {agencyPending ? 'Resume Agency upgrade' : 'Review Agency upgrade'}
                  </ProductButton>}
                </section>
              );
            })}
          </div>
          {canPay && !workspace.hasSubscription && <p className="product-field-hint">Stripe shows the final amount, including any taxes or discounts, before payment.</p>}
          {agencyAvailable && !sameCycle && <p className="product-inline-note">Choose {agencyChange.interval === 'year' ? 'Yearly' : 'Monthly'} to review an Agency upgrade on your current billing cycle.</p>}
          {canManage && canPay && workspace.hasSubscription && (portalError || portalPlanChangesRestricted ? <SubscriptionPlanSupport onBeforeOpen={close} portalUnavailable={Boolean(portalError)} otherChanges={agencyAvailable || agencyPending} />
            : <p className="product-inline-note">Use the billing portal to change your active subscription.</p>)}
          {canManage && !canPay && <p className="product-inline-note">Online checkout is unavailable. <UserJotButton styleType="text" target={{ to: 'messages', compose: { text: 'I have a question about Forms4Web plans.' } }} onBeforeOpen={close}>Contact support</UserJotButton> for plan questions.</p>}
          {!canManage && <p className="product-inline-note">The workspace owner manages plan changes.</p>}
          {canManage && workspace.plan === 'free' && !workspace.hasSubscription && (
            <div className="product-workspace-callout">
              <div>
                <strong>Starter · $49/year</strong>
                <p>For eligible students, early-stage teams, and nonprofits.</p>
              </div>
              <ProductLink to={starterApplicationHref} styleType="secondary" onClick={close}>Apply for Starter</ProductLink>
            </div>
          )}
          <div className="product-actions product-upgrade-actions">
            {canPay && workspace.hasSubscription && <ProductButton styleType="secondary" disabled={busy} onClick={onPortal}>Manage subscription</ProductButton>}
            <ProductLink to={actionUrl} styleType="text" onClick={close}>Compare all plan features</ProductLink>
          </div>
        </>
      )}
    </WorkspaceDialog>
  );
}
