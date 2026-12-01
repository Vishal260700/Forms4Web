import { ArrowRight, Check, Crown } from 'lucide-react';
import { useId, useState } from 'react';
import { planName, planPrice, plans, starterApplicationHref } from '../content/plans';
import { checkoutSubtotal, formatBillingAmount } from './billing-money';
import { featurePlanOptions } from './billing-features';
import { workspaceBillingPath } from './billing-workspace';
import { ProductButton, ProductLink, ProductLoading, ProductNotice } from './components';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton } from './WorkspaceUserJot';
import './workspace-settings.css';

const defaultPlan = plans.find(plan => plan.id === 'pro');

function FeatureBenefits({ plan }) {
  return (
    <ul className="product-upgrade-benefits">
      <li><Check size={17} aria-hidden="true" />{plan.submissions.toLocaleString()} submissions per month</li>
      <li><Check size={17} aria-hidden="true" />Unlimited forms and {plan.submissionHistory} of inbox history</li>
      <li><Check size={17} aria-hidden="true" />{plan.recipients} recipients per notification · {plan.linkedAddresses} linked email slots</li>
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

export function UpgradeFeatureButton({ feature, workspace, minimum, title, description, children = 'Explore plans', styleType = 'secondary', className = '', renderTrigger }) {
  const [open, setOpen] = useState(false);
  const badge = useId();
  const guidance = featurePlanOptions(feature, workspace, minimum);
  const preview = guidance ? guidance.suggested : defaultPlan;
  const query = { upgrade: 'true', ...(feature && { feature }), ...(minimum && { minimum }) };
  const target = workspaceBillingPath('/app/billing', workspace?.id, query);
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
        <WorkspaceDialog title={title ?? guidance?.title ?? 'Plan upgrade'}
          description={description ?? guidance?.description ?? 'Compare plans to find the allowance and tools your workspace needs.'} onClose={() => setOpen(false)}>
          {close => (
            <>
              {preview && <div className="product-feature-benefits">
                <h3><Crown size={19} aria-hidden="true" /> {preview.name}</h3>
                {guidance?.byPlan[preview.id] && <p className="product-upgrade-feature-match">{guidance.byPlan[preview.id]}</p>}
                <FeatureBenefits plan={preview} />
              </div>}
              <div className="product-actions product-upgrade-actions">
                <ProductButton styleType="secondary" onClick={close}>Maybe later</ProductButton>
                <ProductLink to={target} onClick={close}>Compare plans <ArrowRight size={16} aria-hidden="true" /></ProductLink>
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

export function UpgradePlansDialog({ workspace, feature, minimum, interval, onInterval, selectedPlan, canPay, busy, error, onCheckout, onPortal, onClose, invalidCapacity, portalPlanChangesRestricted, portalError, checkoutAddons, checkoutPrices, selectedAddons, agencyChange, onAgencyChange }) {
  const canManage = workspace.role === 'owner';
  const businessPlans = plans.filter(plan => plan.id !== 'starter');
  const actionUrl = '/pricing#compare';
  const guidance = featurePlanOptions(feature, workspace, minimum);
  const suggestedPlan = selectedPlan || (guidance ? guidance.suggested?.id : defaultPlan.id);
  const agencyPending = agencyChange?.state === 'pending';
  const agencyAvailable = agencyChange?.state === 'ready';
  const sameCycle = agencyChange?.interval === interval;

  return (
    <WorkspaceDialog
      title="Upgrade your plan"
      description={guidance?.description ?? 'Choose the submission allowance and features your workspace needs.'}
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
          <ProductNotice error={error} />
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
              const featureBenefit = guidance?.byPlan[plan.id];
              const canCheckout = plan.id !== 'free' && canPay && !workspace.hasSubscription && (!guidance || featureBenefit);
              const expectedPrice = checkoutSubtotal([{ rate: price, quantity: 1 }, ...selectedAddons]);
              return (
                <section
                  className="product-panel product-billing-plan product-upgrade-plan"
                  key={plan.id}
                  data-color={plan.tone}
                  data-selected={plan.id === suggestedPlan || undefined}
                >
                  <div className="product-upgrade-plan-heading">
                    <h3>{plan.name}</h3>
                    {!selectedPlan && guidance?.suggested?.id === plan.id && <span className="product-pill" data-state="good">Suggested</span>}
                  </div>
                  <p>{plan.description}</p>
                  {featureBenefit && <p className="product-upgrade-feature-match">{featureBenefit}</p>}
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
          {canManage && workspace.plan === 'free' && !workspace.hasSubscription && (!guidance || guidance.byPlan.starter) && (
            <div className="product-workspace-callout">
              <div>
                <strong>Starter · $49/year</strong>
                <p>For eligible students, early-stage teams, and nonprofits.</p>
                {guidance?.byPlan.starter && <p className="product-upgrade-feature-match">{guidance.byPlan.starter}</p>}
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
