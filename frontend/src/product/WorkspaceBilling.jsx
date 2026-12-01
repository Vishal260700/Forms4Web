import { ArrowUpRight, CreditCard, Gauge, HardDrive, Mail, Plus, ReceiptText, Sparkles, UsersRound } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { planName, plans } from '../content/plans';
import { productApi, useProductAction, useProductResource } from './api';
import { checkoutSubtotal, formatBillingAmount } from './billing-money';
import { workspaceBillingPath } from './billing-workspace';
import { ProductButton, ProductLink, ProductLoading, ProductNotice, ProductSectionHeader, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton, useWorkspaceUserJot } from './WorkspaceUserJot';
import WorkspaceBillingDetails from './WorkspaceBillingDetails';
import WorkspacePlanChange from './WorkspacePlanChange';
import WorkspaceProcessingAgreement from './WorkspaceProcessingAgreement';
import { BillingCycleSelector, SubscriptionPlanSupport, UpgradePlansDialog } from './WorkspaceUpgrade';
import './workspace-settings.css';

const addons = [
  { sku: 'linkedAddresses', label: 'Linked email addresses', allowance: '25 additional addresses per pack', icon: Mail, color: 'lavender' },
  { sku: 'whiteLabel', label: 'Email branding removal', allowance: 'Remove Forms for Web branding from submission emails', icon: Sparkles, color: 'gold' },
  { sku: 'storage', label: 'Attachment storage', allowance: '10 GB of additional storage per pack', icon: HardDrive, color: 'mint' },
  { sku: 'seats', label: 'Extra team seats', allowance: 'One additional teammate per seat', icon: UsersRound, color: 'lavender' },
];
const invoiceStatus = { open: 'Open', paid: 'Paid', uncollectible: 'Uncollectible', void: 'Void' };
const invoiceDateFormat = { dateStyle: 'medium' };
const subscriptionLabels = {
  active: 'Active', trialing: 'In trial', past_due: 'Payment overdue', unpaid: 'Payment required',
  incomplete: 'Payment pending', incomplete_expired: 'Payment expired', paused: 'Paused', canceled: 'Ended',
};
const paymentRecovery = new Set(['past_due', 'unpaid', 'incomplete']);

function goToStripe(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !['checkout.stripe.com', 'billing.stripe.com'].includes(url.hostname)) {
    throw new Error('Billing returned an unexpected destination. Please try again.');
  }
  window.location.assign(url.href);
}

function InvoiceHistory({ workspaceId }) {
  const [cursors, setCursors] = useState([null]);
  const cursor = cursors.at(-1);
  const path = workspaceBillingPath('/billing/invoices', workspaceId, cursor ? { cursor } : {});
  const { data, error, loading, reload } = useProductResource(path, workspaceId);
  const date = useProductDate(invoiceDateFormat);
  const invoices = data?.invoices ?? [];

  return (
    <section className="product-panel" aria-labelledby="invoice-history-heading">
      <div className="product-panel-heading">
        <div><h2 id="invoice-history-heading">Invoice history</h2><p>View your workspace invoices and download copies from Stripe.</p></div>
        <span className="product-icon-tile" data-color="lavender"><ReceiptText size={21} aria-hidden="true" /></span>
      </div>
      {loading && <ProductLoading label="Loading invoices…" />}
      <ProductNotice error={error} />
      {error && <ProductButton styleType="secondary" onClick={reload}>Try again</ProductButton>}
      {data && invoices.length === 0 && <p className="product-inline-note">No finalized invoices on this page.</p>}
      {invoices.length > 0 && <ul className="product-team-list product-invoice-list">
        {invoices.map(invoice => (
          <li key={invoice.id}>
            <div className="product-row-grow"><strong>{invoice.number || 'Invoice'}</strong><small>{date(invoice.created)}</small></div>
            <span className="product-pill" data-state={invoice.status === 'paid' ? 'good' : undefined}>{invoiceStatus[invoice.status]}</span>
            <strong className="product-invoice-total">{formatBillingAmount(invoice.total, invoice.currency)}</strong>
            <div className="product-actions">
              {invoice.hostedUrl && <a className="product-button product-button-secondary" href={invoice.hostedUrl} target="_blank" rel="noreferrer" aria-label={`View invoice ${invoice.number ?? ''} in Stripe`.trim()}>View invoice <ArrowUpRight size={15} aria-hidden="true" /></a>}
              {invoice.pdfUrl && <a className="product-button product-button-text" href={invoice.pdfUrl} target="_blank" rel="noreferrer" aria-label={`Download invoice ${invoice.number ?? ''} PDF`.trim()}>Download PDF</a>}
            </div>
          </li>
        ))}
      </ul>}
      {(cursors.length > 1 || data?.nextCursor) && <div className="product-pagination" role="group" aria-label="Invoice history pages">
        <p aria-live="polite">Page {cursors.length}</p>
        {cursors.length > 1 && <ProductButton styleType="secondary" onClick={() => setCursors(current => current.slice(0, -1))}>Newer invoices</ProductButton>}
        {data?.nextCursor && <ProductButton styleType="secondary" onClick={() => setCursors(current => [...current, data.nextCursor])}>Older invoices</ProductButton>}
      </div>}
    </section>
  );
}

function CurrentSubscription({ subscription, workspacePlan, loading, children }) {
  const date = useProductDate(invoiceDateFormat);
  const { status, plan, interval, currentPeriodEnd, cancellationScheduled, cancelAt } = subscription ?? {};
  const active = status === 'active' || status === 'trialing';
  const paymentRequired = paymentRecovery.has(status);
  return <>
    <div className="product-billing-status">
      <span className="product-pill" data-state="good">{planName(workspacePlan)} plan</span>
      {status && <span className="product-pill" data-state={paymentRequired ? 'bad' : undefined}>{subscriptionLabels[status]}</span>}
      {active && interval && <span className="product-pill">{interval === 'year' ? 'Annual billing' : 'Monthly billing'}</span>}
    </div>
    {children}
    {loading && <ProductLoading label="Checking your subscription…" />}
    {cancellationScheduled && <p className="product-inline-note" role="status">
      {cancelAt ? `Cancellation scheduled for ${date(cancelAt)}.` : 'Cancellation is scheduled.'}
    </p>}
    {!cancellationScheduled && currentPeriodEnd && <p className="product-inline-note">
      Current billing period ends <time dateTime={new Date(currentPeriodEnd).toISOString()}>{date(currentPeriodEnd)}</time>.
    </p>}
    {paymentRequired && <p className="product-inline-note" role="status">
      Open the billing portal to review your payment method and any open invoice.
    </p>}
    {active && plan && plan !== workspacePlan && <p className="product-inline-note" role="status">
      Stripe shows the {planName(plan)} plan. Workspace access updates after billing sync.
    </p>}
  </>;
}

function AddonRows({ interval, rates, unavailablePrices, children, target }) {
  const targetedRow = useRef(null);
  useEffect(() => {
    const row = targetedRow.current;
    if (!row) return;
    const frame = window.requestAnimationFrame(() => {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [target]);

  return (
    <ul className="product-billing-addons">
      {addons.map(addon => {
        const { sku, label, allowance, icon: Icon, color } = addon;
        const rate = rates?.[sku];
        return (
          <li key={sku} className="product-billing-addon"
            ref={target === sku ? targetedRow : undefined}
            tabIndex={target === sku ? -1 : undefined}
            data-addons-target={target === sku || undefined}>
            <span className="product-icon-tile" data-color={color}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <h3>{label}</h3>
              <p>{allowance}</p>
              {rate
                ? <p className="product-billing-addon-price">{formatBillingAmount(rate.amount, rate.currency)} per {interval}</p>
                : unavailablePrices?.has(sku) && <p className="product-billing-addon-price">Price unavailable</p>}
            </div>
            {children(addon)}
          </li>
        );
      })}
    </ul>
  );
}

function CheckoutAddonSummary({ selected, interval, prices, busy, onEdit }) {
  const total = checkoutSubtotal(selected);
  return <section className="product-checkout-addons" aria-label="Checkout add-ons">
    <div className="product-checkout-addons-header">
      <h3>Checkout add-ons</h3>
      <ProductButton styleType="secondary" aria-haspopup="dialog" disabled={busy} onClick={onEdit}>
        {selected.length ? 'Edit add-ons' : 'Choose add-ons'}
      </ProductButton>
    </div>
    {selected.length > 0 && <>
      <ul>{selected.map(({ sku, label, quantity }) => <li key={sku}>{label}{sku !== 'whiteLabel' && ` × ${quantity.toLocaleString()}`}</li>)}</ul>
      <p>{total ? `${formatBillingAmount(total.subtotal, total.currency)} per ${interval} in add-ons` : prices.loading ? 'Loading add-on pricing…' : 'Review add-ons with unavailable or mismatched prices.'}</p>
    </>}
  </section>;
}

function CheckoutAddonsDialog({ canManage, canPay, canEdit, interval, onInterval, prices, rates, whiteLabel, onWhiteLabel, capacity, onCapacity, enabled, invalidCapacity, onClose, onContinue, target, returnToPlans }) {
  const { loading, error, reload } = prices;
  const unavailablePrices = prices.data && new Set(addons.filter(({ sku }) => !rates[sku]).map(({ sku }) => sku));
  const selectedWithoutPrice = prices.data && [...enabled].some(sku => !rates[sku] && (sku === 'whiteLabel' ? whiteLabel : Number(capacity[sku]) > 0));

  return (
    <WorkspaceDialog title="Subscription add-ons" description="Add capacity or remove email branding with a Pro or Agency subscription." size="medium" onClose={onClose}>
      {close => (
        <>
          {canEdit && <div className="product-upgrade-toolbar"><BillingCycleSelector interval={interval} onInterval={onInterval} /></div>}
          {loading && <ProductLoading label="Loading add-on prices…" />}
          <ProductNotice error={error} />
          {error && <ProductButton styleType="secondary" onClick={reload}>Retry prices</ProductButton>}
          <AddonRows interval={interval} rates={rates} unavailablePrices={unavailablePrices} target={target}>
            {({ sku, label }) => canEdit && enabled.has(sku) && (sku === 'whiteLabel'
              ? <input type="checkbox" aria-label={label} checked={whiteLabel} disabled={!rates[sku] && !whiteLabel}
                  onChange={event => onWhiteLabel(event.target.checked)} />
              : <input type="number" min="0" step="1" aria-label={label} value={capacity[sku] ?? ''} placeholder="0"
                  disabled={!rates[sku] && !capacity[sku]} onChange={event => onCapacity({ ...capacity, [sku]: event.target.value })} />)}
          </AddonRows>
          {!canManage && <p className="product-inline-note">The workspace owner manages add-ons.</p>}
          {canManage && !canEdit && <p className="product-inline-note" role="status">{canPay
            ? 'Online checkout for add-ons is currently unavailable.' : 'Online billing is currently unavailable.'}</p>}
          {selectedWithoutPrice && <p className="product-inline-note" role="status">Clear add-ons without a price or choose a different billing cycle.</p>}
          {invalidCapacity && <p className="product-inline-note" role="status">Enter a whole number of packs or seats, starting at zero.</p>}
          <div className="product-actions product-billing-addon-actions">
            {canManage && !canEdit && <UserJotButton styleType="secondary" target={{ to: 'messages', compose: { text: 'I have a question about subscription add-ons.' } }} onBeforeOpen={close}>Contact support</UserJotButton>}
            {!returnToPlans && <ProductButton styleType={canEdit ? 'secondary' : 'text'} onClick={close}>{canEdit ? 'Keep selections' : 'Close'}</ProductButton>}
            {canEdit && <ProductButton disabled={loading || selectedWithoutPrice || invalidCapacity} onClick={onContinue}>{returnToPlans ? 'Back to plans' : 'Choose a plan'}</ProductButton>}
          </div>
        </>
      )}
    </WorkspaceDialog>
  );
}

function AddonReview({ quote, processing }) {
  const heading = useRef(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const estimate = formatBillingAmount(Math.abs(quote.adjustment), quote.currency);

  return (
    <div className="product-addon-review">
      <h3 ref={heading} tabIndex={-1}>Review add-on changes</h3>
      <ul>
        {quote.changes.map(({ sku, before, after, amount }) => {
          const addon = addons.find(item => item.sku === sku);
          return (
            <li key={sku}>
              <div><strong>{addon.label}</strong><p>{before.toLocaleString()} → {after.toLocaleString()}</p></div>
              {amount !== null && <span>{formatBillingAmount(amount * after, quote.currency)} per {quote.interval}</span>}
            </li>
          );
        })}
      </ul>
      <p className="product-addon-estimate"><strong>{quote.adjustment < 0 ? 'Estimated credit' : 'Estimated charge'} for this billing period</strong><strong>{estimate}</strong></p>
      <p>Stripe accounts for your balance and attempts payment using your saved method. Credits reduce future invoices. Recurring amounts are shown before taxes and discounts.</p>
      <p>Changes take effect after Stripe applies the update. Lower limits can affect new team invitations, email links, and uploads.</p>
      {processing && <p role="status">Stripe is still processing this change. Retry confirmation to check the same request.</p>}
    </div>
  );
}

function SubscriptionAddonsDialog({ workspaceId, canPay, canManage, onClose, onPortal, onUpdate, target }) {
  const resource = useProductResource(canManage && canPay ? workspaceBillingPath('/billing/addons', workspaceId) : null, workspaceId);
  const [draft, setDraft] = useState({});
  const [quote, setQuote] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const toast = useToast();
  const { busy, error, run, clearError } = useProductAction(failure => {
    if (![400, 409, 422, 502].includes(failure.status)) toast.error(failure);
  });
  const available = resource.data?.addons ?? {};
  const eligibleChanges = Object.fromEntries(Object.entries(draft).filter(([sku, value]) => {
    return available[sku] && Number(value || 0) !== available[sku].quantity;
  }).map(([sku, value]) => [sku, Number(value || 0)]));
  const hasChanges = Object.keys(eligibleChanges).length > 0;
  const invalidChanges = Object.entries(eligibleChanges).some(([sku, value]) =>
    !Number.isSafeInteger(value) || value < 0 || (!available[sku].canIncrease && value > available[sku].quantity));
  const rates = Object.fromEntries(Object.entries(available).filter(([, rate]) => rate.amount !== null)
    .map(([sku, rate]) => [sku, { amount: rate.amount, currency: resource.data.currency }]));
  const invoiceUrl = outcome?.invoiceUrl ?? resource.data?.invoiceUrl;
  const pendingPayment = outcome?.status === 'pending' || resource.data?.state === 'pending';
  const unavailable = !canPay || resource.data?.state === 'unavailable';
  const noEditableAddons = resource.data?.state === 'ready' && !Object.values(available).some(item => item.canIncrease || item.quantity);
  const unavailablePrices = new Set(addons.filter(({ sku }) => !rates[sku]).map(({ sku }) => sku));
  const providerIssue = unavailable || noEditableAddons || resource.error || error?.status === 502;

  function review() {
    setOutcome(null);
    void run(async () => setQuote(await productApi(workspaceBillingPath('/billing/addons/review', workspaceId), {
      method: 'POST', body: { quantities: eligibleChanges },
    })));
  }

  function refresh() {
    setQuote(null);
    setDraft({});
    setOutcome(null);
    clearError();
    resource.reload();
    onUpdate();
  }

  function confirm() {
    void run(async () => {
      const response = await productApi(workspaceBillingPath('/billing/addons/apply', workspaceId), { method: 'POST', body: { quote: quote.quote } });
      setOutcome(response);
      if (response.status === 'applied') toast.success('Stripe applied your add-on changes. Workspace limits refresh after billing sync.');
      if (response.status !== 'processing') {
        setQuote(null);
        setDraft({});
        resource.reload();
        onUpdate();
      }
    });
  }

  return (
    <WorkspaceDialog title="Subscription add-ons" description="Manage the add-ons billed with your existing subscription." size="medium" onClose={onClose} busy={busy}>
      {close => (
        <>
          <ProductNotice error={[400, 409, 422, 502].includes(error?.status) ? error : resource.error} />
          {!canManage && <p className="product-inline-note">The workspace owner manages add-ons.</p>}
          {resource.loading && <ProductLoading label="Checking your subscription…" />}
          {canManage && unavailable && <p className="product-inline-note">{resource.data?.reason || 'Billing is unavailable for this workspace.'}</p>}
          {noEditableAddons && <p className="product-inline-note" role="status">Add-on prices are currently unavailable for this subscription.</p>}
          {pendingPayment && <p className="product-inline-note" role="status">Stripe is waiting for payment. Access stays on your existing add-ons until Stripe applies the change.</p>}
          {!quote && !pendingPayment && resource.data?.state === 'ready' && (
            <AddonRows interval={resource.data.interval} rates={rates} unavailablePrices={unavailablePrices} target={target}>
              {({ sku, label }) => {
                const item = available[sku];
                const quantity = draft[sku] ?? item?.quantity;
                if (!item || (!item.canIncrease && !item.quantity)) return null;
                return sku === 'whiteLabel'
                  ? <input type="checkbox" aria-label={label} checked={Boolean(quantity)}
                      onChange={event => setDraft(current => ({ ...current, [sku]: Number(event.target.checked) }))} />
                  : <input type="number" min="0" max={item.canIncrease ? undefined : item.quantity} step="1" aria-label={label}
                      value={quantity} onChange={event => setDraft(current => ({ ...current, [sku]: event.target.value }))} />;
              }}
            </AddonRows>
          )}
          {target !== 'true' && !quote && !pendingPayment && !resource.loading && resource.data?.state !== 'ready' && (
            <AddonRows target={target}>{() => null}</AddonRows>
          )}
          {quote && <AddonReview quote={quote} processing={outcome?.status === 'processing'} />}
          {invalidChanges && <p className="product-inline-note" role="status">Enter a valid whole number of packs or seats.</p>}
          <div className="product-actions product-billing-addon-actions">
            {(providerIssue || pendingPayment) && canManage && canPay && <ProductButton styleType="secondary" disabled={busy} onClick={() => { close(); onPortal(); }}>Billing portal</ProductButton>}
            {providerIssue && canManage && <UserJotButton styleType="text" disabled={busy} target={{ to: 'messages', compose: { text: 'I have a question about my subscription add-ons.' } }} onBeforeOpen={close}>Contact support</UserJotButton>}
            {pendingPayment && invoiceUrl && <a className="product-button product-button-primary" href={invoiceUrl} target="_blank" rel="noreferrer">Pay invoice in Stripe <ArrowUpRight size={16} aria-hidden="true" /></a>}
            {(pendingPayment || outcome?.status === 'applied' || resource.error) && <ProductButton styleType="secondary" disabled={busy} onClick={refresh}>Refresh status</ProductButton>}
            {quote && <ProductButton styleType="secondary" disabled={busy} onClick={() => { setQuote(null); clearError(); }}>Back to selection</ProductButton>}
            {quote
              ? <ProductButton disabled={busy} onClick={confirm}>{busy ? 'Confirming…' : outcome?.status === 'processing' || error?.status === 502 ? 'Retry confirmation' : 'Confirm add-on changes'}</ProductButton>
              : <ProductButton disabled={busy || unavailable || pendingPayment || !hasChanges || invalidChanges} onClick={review}>{busy ? 'Preparing review…' : 'Review changes'}</ProductButton>}
            <ProductButton styleType="text" disabled={busy} onClick={close}>Close</ProductButton>
          </div>
        </>
      )}
    </WorkspaceDialog>
  );
}

function UsageCard({ workspace }) {
  const resetDate = useProductDate();
  const { data, error, reload } = useProductResource(`/dashboard/usage?workspace=${encodeURIComponent(workspace.id)}`, workspace.id, 15_000);
  const usage = data?.usage ?? workspace.submissionUsage;
  const used = usage?.used ?? workspace.submissionsUsed ?? 0;
  const limit = usage?.limit ?? workspace.submissionLimit ?? 0;

  return (
    <section className="product-panel product-billing-usage">
      <div className="product-panel-heading">
        <div><h2>Monthly submission usage</h2><p>Accepted submissions across this workspace</p></div>
        <span className="product-icon-tile" data-color="mint"><Gauge size={21} aria-hidden="true" /></span>
      </div>
      <p className="product-billing-status"><strong>{used.toLocaleString()}</strong>{limit > 0 ? `of ${limit.toLocaleString()} submissions` : 'submissions'}</p>
      {limit > 0 && <progress aria-label="Monthly submission usage" max={limit} value={Math.min(used, limit)} />}
      {usage?.resetsAt && <p className="product-field-hint">Resets <time dateTime={usage.resetsAt}>{resetDate(usage.resetsAt)}</time></p>}
      {error && <div className="product-actions"><ProductButton styleType="text" onClick={reload}>Refresh usage</ProductButton></div>}
    </section>
  );
}

function PendingCheckout({ workspaceId, returned, onRefresh, onResolved }) {
  const path = '/billing/checkout/pending';
  const { data, error, reload } = useProductResource(workspaceBillingPath(path, workspaceId), workspaceId);
  const toast = useToast();
  const action = useProductAction(failure => {
    if (failure.status !== 409) toast.error(failure);
  });
  const [discard, setDiscard] = useState(null);
  const reference = data?.reference;
  const selection = data?.selection;
  const editing = Boolean(discard?.selection);
  const selectedAddons = selection ? addons.flatMap(({ sku, label }) => {
    const quantity = sku === 'whiteLabel' ? Number(selection.whiteLabel) : selection.capacityPacks[sku];
    return quantity > 0 ? [{ sku, label, quantity }] : [];
  }) : [];

  function refresh() {
    action.clearError();
    reload();
    onRefresh();
  }

  async function resolve(operation, currentReference, selectionToEdit) {
    return action.run(async () => {
      const result = await productApi(path, { method: 'POST', body: { action: operation, reference: currentReference, workspace: workspaceId } });
      if (operation === 'resume' && result.url) {
        goToStripe(result.url);
        return;
      }
      if (result.expired !== true) throw new Error('Billing could not verify that the payment link expired. Refresh checkout and try again.');
      if (operation === 'discard') toast.success(selectionToEdit ? 'Previous checkout link expired.' : 'Checkout discarded.');
      else toast.info('Checkout expired. You can choose a new plan.');
      reload();
      if (operation === 'resume') onResolved();
    });
  }

  function confirmDiscard(selectionToEdit) {
    action.clearError();
    setDiscard({ reference, selection: selectionToEdit });
  }

  return <>
    {returned && error && <>
      <ProductNotice error={error} />
      <ProductButton styleType="text" onClick={refresh}>Refresh checkout</ProductButton>
    </>}
    {reference && <div className="product-workspace-callout">
      <div className="product-pending-checkout-summary">
        <strong>Pending checkout</strong>
        {selection ? <>
          <p>{planName(selection.plan)} · {selection.interval === 'year' ? 'Yearly' : 'Monthly'}</p>
          {selectedAddons.length > 0 && <ul className="product-upgrade-benefits" aria-label="Selected checkout add-ons">
            {selectedAddons.map(({ sku, label, quantity }) => <li key={sku}>{label}{sku === 'whiteLabel' ? '' : ` × ${quantity.toLocaleString()}`}</li>)}
          </ul>}
          {selection.quote && <p className="product-field-hint">Reserved subtotal {formatBillingAmount(selection.quote.subtotal, selection.quote.currency)} before taxes or discounts.</p>}
        </> : <p>Continue with your selection or discard it to choose a different plan or add-ons.</p>}
      </div>
      <div className="product-actions">
        <ProductButton styleType="secondary" disabled={action.busy} onClick={() => void resolve('resume', reference)}>Continue checkout</ProductButton>
        {selection && selection.plan !== 'starter' &&
          <ProductButton styleType="secondary" disabled={action.busy} onClick={() => confirmDiscard(selection)}>Edit selection</ProductButton>}
        <ProductButton styleType="text" disabled={action.busy} onClick={() => confirmDiscard(null)}>Discard checkout</ProductButton>
      </div>
    </div>}
    {!discard && action.error?.status === 409 && <>
      <ProductNotice error={action.error} />
      <ProductButton styleType="text" onClick={refresh}>Refresh checkout</ProductButton>
    </>}
    {discard && <WorkspaceDialog title={editing ? 'Edit your checkout selection?' : 'Discard this checkout?'}
      description={editing ? 'The current payment link will expire. Review your plan and add-ons at current prices before starting a new checkout.' :
        'This checkout link will expire. You can start a new checkout with a different selection.'}
      size="compact" danger={!editing} busy={action.busy} onClose={() => { setDiscard(null); action.clearError(); }}>
      {close => <>
        {action.error?.status === 409 && <ProductNotice error={action.error} />}
        <div className="product-actions">
          <ProductButton styleType="secondary" disabled={action.busy} onClick={close} data-initial-focus>Keep checkout</ProductButton>
          {action.error?.status === 409
            ? <ProductButton styleType="secondary" onClick={() => { close(); refresh(); }}>Refresh checkout</ProductButton>
            : <ProductButton styleType={editing ? 'primary' : 'danger'} disabled={action.busy} onClick={async () => {
                if (await resolve('discard', discard.reference, discard.selection)) {
                  close();
                  onResolved(discard.selection);
                }
              }}>{editing ? 'Expire link and edit' : 'Discard checkout'}</ProductButton>}
        </div>
      </>}
    </WorkspaceDialog>}
  </>;
}

function isUncertainPlanChange(error) {
  return !error.status || error.status >= 500;
}

function AgencyUpgradeFlow({ workspace, availability, onClose, onRefresh, onPortal, portalBusy }) {
  const { data: offer, error: offerError, loading: offerLoading } = availability;
  const support = useWorkspaceUserJot();
  const toast = useToast();
  const [reviewInterval, setReviewInterval] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const confirmation = useProductAction(error => {
    if (isUncertainPlanChange(error)) toast.error(error);
  });
  const confirmationError = confirmation.error && !isUncertainPlanChange(confirmation.error) ? confirmation.error : null;
  const planActive = workspace.plan === 'business';

  useEffect(() => {
    if (!planActive && !submitted && reviewInterval === null && offer?.state === 'ready') setReviewInterval(offer.interval);
  }, [offer, planActive, reviewInterval, submitted]);

  const request = useMemo(() => reviewInterval ? { method: 'POST', body: {
    plan: 'business', interval: reviewInterval, workspace: workspace.id,
  } } : undefined, [reviewInterval, workspace.id]);
  const review = useProductResource(request ? '/billing/plan-changes/review' : null, workspace.id, 0, request);
  const pending = offer?.state === 'pending' ? { status: 'pending', invoiceUrl: offer.invoiceUrl } : null;
  const outcome = pending ?? (submitted?.status === 'pending' && offer ? { status: 'processing' } : submitted);
  const unavailable = offer?.state === 'unavailable' && !outcome && !planActive;

  function reviewAgain() {
    confirmation.clearError();
    if (offer?.state !== 'ready') {
      onRefresh();
    } else if (offer.interval === reviewInterval) {
      review.reload();
    } else {
      setReviewInterval(offer.interval);
    }
  }

  function confirm(quote) {
    if (confirmation.busy || portalBusy || planActive || !review.data || quote !== review.data.quote ||
        (outcome && outcome.status !== 'processing')) return;
    void confirmation.run(async () => {
      try {
        const result = await productApi('/billing/plan-changes/apply', { method: 'POST', body: { quote, workspace: workspace.id } });
        setSubmitted(result);
        if (result.status === 'applied') toast.success('Stripe applied your Agency upgrade.');
      } catch (error) {
        if (isUncertainPlanChange(error)) setSubmitted({ status: 'processing' });
        throw error;
      } finally {
        onRefresh();
      }
    });
  }

  return <WorkspacePlanChange estimate={review.data} outcome={outcome} planActive={planActive} addons={addons}
    loading={!outcome && !planActive && (offerLoading || review.loading || (offer?.state === 'ready' && reviewInterval === null))}
    busy={confirmation.busy || portalBusy} error={planActive ? null : confirmationError || offerError || (unavailable
      ? { message: 'This subscription is unavailable for an online upgrade. Check billing or contact support.' } : review.error)}
    onClose={onClose} onReview={reviewAgain} onConfirm={confirm} onRefresh={onRefresh} onPortal={onPortal}
    onSupport={close => { close(); void support.open({ to: 'messages', compose: { text: 'I need help upgrading my Forms4Web subscription to Agency.' } }); }} />;
}

function CheckoutReturnStatus({ workspace, sessionId, revision, onRefresh, onDismiss }) {
  const active = workspace.hasSubscription && workspace.plan !== 'free';
  const workspaceId = workspace.id;
  const refreshBilling = useEffectEvent(onRefresh);
  const request = useMemo(() => sessionId ? { method: 'POST', body: { workspace: workspaceId, sessionId } } : undefined, [workspaceId, sessionId]);
  const retryDelay = useMemo(() => {
    let checks = 0;
    return (data, error) => {
      checks++;
      const retryable = data?.status === 'pending' || (error && (!error.status || error.status >= 500));
      return checks < 3 && retryable ? 2500 : 0;
    };
  }, [workspaceId, sessionId, revision]);
  const recovery = useProductResource(!active && request ? '/billing/checkout/return' : null, workspaceId, retryDelay, request);
  const state = recovery.data?.status;

  useEffect(() => {
    if (state === 'current') refreshBilling();
  }, [state]);

  useEffect(() => {
    if (active || sessionId) return;
    let checks = 0;
    let timer;
    function check() {
      refreshBilling();
      checks++;
      if (checks < 3) timer = window.setTimeout(check, 2500);
    }
    timer = window.setTimeout(check, 0);
    return () => window.clearTimeout(timer);
  }, [workspaceId, active, sessionId, revision]);

  if (active) return <ProductNotice>The {planName(workspace.plan)} subscription is active for this workspace.</ProductNotice>;
  if (recovery.loading) return <ProductLoading label="Checking your checkout with Stripe…" />;
  if (state === 'expired' || state === 'unavailable') return <div className="product-inline-note" role="status">
    <p>{state === 'expired' ? 'This checkout has expired.' : 'This checkout is unavailable for this workspace.'}</p>
    <ProductButton styleType="text" onClick={onDismiss}>Back to billing</ProductButton>
  </div>;
  return <>
    {recovery.error && <ProductNotice error={recovery.error} />}
    <p className="product-inline-note" role="status">Your plan will update once Stripe confirms checkout.</p>
  </>;
}

function BillingPage({ session, onRefresh }) {
  const { workspace, capabilities } = session;
  const [params, setParams] = useSearchParams();
  const [showBillingDetails, setShowBillingDetails] = useState(false);
  const [invoiceRevision, setInvoiceRevision] = useState(0);
  const [checkoutRevision, setCheckoutRevision] = useState(0);
  const [whiteLabel, setWhiteLabel] = useState(false);
  const [capacity, setCapacity] = useState({});
  const toast = useToast();
  const action = useProductAction(failure => {
    if (failure.status !== 409) toast.error(failure);
  });
  const portalAction = useProductAction(toast.error);
  const billingBusy = action.busy || portalAction.busy;
  const cycle = params.get('cycle');
  const selectedPlan = plans.find(plan => plan.id === params.get('plan'))?.id;
  const checkoutResult = params.get('checkout');
  const returnedSession = params.get('session_id');
  const portalReturn = params.get('portal') === 'return';
  const addOnTarget = params.get('addons');
  const showAddons = addOnTarget === 'true' || addons.some(addon => addon.sku === addOnTarget);
  const wantsUpgrade = params.get('upgrade') === 'true' || Boolean(selectedPlan);
  const canManage = workspace.role === 'owner';
  const canPay = canManage && Boolean(capabilities?.billing);
  const showPortal = canPay && workspace.hasBillingAccount;
  const status = useProductResource(showPortal && workspace.hasSubscription
    ? '/billing/subscription?workspace=' + encodeURIComponent(workspace.id) : null, workspace.id);
  const subscription = status.data?.subscription;
  const interval = ['month', 'monthly'].includes(cycle) || (!cycle && subscription?.interval === 'month') ? 'month' : 'year';
  const showPlanChange = !showAddons && showPortal && workspace.hasSubscription && ['pro', 'business'].includes(workspace.plan) && params.get('planChange') === 'agency';
  const showUpgrade = !showAddons && !showPlanChange && wantsUpgrade;
  const workspaceHasAddons = workspace.whiteLabel || Object.values(workspace.capacityPacks ?? {}).some(quantity => quantity > 0);
  const planChange = useProductResource(showPortal && workspace.hasSubscription && (showPlanChange ||
    (workspace.plan === 'pro' && (workspaceHasAddons || subscription?.portalPlanChangesRestricted)))
    ? '/billing/plan-changes?workspace=' + encodeURIComponent(workspace.id) : null, workspace.id);
  const agencyChange = planChange.data;
  const canShowAgencyChange = agencyChange?.state === 'ready' || agencyChange?.state === 'pending';
  const checkoutReturned = checkoutResult === 'success';
  const addonsEnabled = new Set([...(capabilities?.capacityCheckout ?? []), ...(capabilities?.whiteLabelCheckout ? ['whiteLabel'] : [])]);
  const capacityPacks = Object.fromEntries(
    Object.entries(capacity).filter(([sku]) => addonsEnabled.has(sku)).map(([sku, value]) => [sku, Number(value || 0)]),
  );
  const invalidCapacity = Object.values(capacityPacks).some(quantity => !Number.isSafeInteger(quantity) || quantity < 0);
  const canSetCheckoutAddons = canPay && !workspace.hasSubscription && addonsEnabled.size > 0;
  const checkoutPrices = useProductResource(canPay && (showUpgrade || (showAddons && canSetCheckoutAddons))
    ? '/billing/checkout/prices?workspace=' + encodeURIComponent(workspace.id) : null, workspace.id);
  const addonRates = Object.fromEntries(addons.map(({ sku }) => [sku, checkoutPrices.data?.prices?.[sku]?.[interval]]));
  const checkoutAddons = addons.flatMap(addon => {
    const { sku } = addon;
    const quantity = sku === 'whiteLabel' ? Number(whiteLabel && addonsEnabled.has(sku)) : capacityPacks[sku];
    return Number.isSafeInteger(quantity) && quantity > 0 ? [{ ...addon, quantity, rate: addonRates[sku] }] : [];
  });
  const ownedPacks = Object.entries(workspace.capacityPacks ?? {}).filter(([, quantity]) => quantity > 0);

  function changeParams(update) {
    const next = new URLSearchParams(params);
    update(next);
    setParams(next, { replace: true });
  }

  function showPlans() {
    action.clearError();
    portalAction.clearError();
    changeParams(next => { next.delete('addons'); next.delete('planChange'); next.set('upgrade', 'true'); next.delete('feature'); next.delete('minimum'); });
  }

  function closeAddons() {
    changeParams(next => next.delete('addons'));
  }

  function continueToPlans() {
    changeParams(next => { next.delete('addons'); next.set('upgrade', 'true'); });
  }

  function setBillingCycle(cycle) {
    changeParams(next => next.set('cycle', cycle));
  }

  function closePlans() {
    action.clearError();
    portalAction.clearError();
    changeParams(next => { next.delete('upgrade'); next.delete('feature'); next.delete('minimum'); next.delete('plan'); });
  }

  function openAgencyChange() {
    portalAction.clearError();
    changeParams(next => { next.delete('addons'); next.set('planChange', 'agency'); });
  }

  function closeAgencyChange() {
    portalAction.clearError();
    changeParams(next => next.delete('planChange'));
  }

  function openPortal() {
    void portalAction.run(async () => {
      const { url } = await productApi('/billing/portal', { method: 'POST', body: { workspace: workspace.id } });
      goToStripe(url);
    });
  }

  function startCheckout(plan, expectedPrice) {
    void action.run(async () => {
      try {
        const { url } = await productApi('/billing/checkout', { method: 'POST',
          body: { plan, interval, workspace: workspace.id, expectedPrice, whiteLabel: addonsEnabled.has('whiteLabel') && whiteLabel, capacityPacks },
        });
        goToStripe(url);
      } catch (error) {
        if (error.status === 409) checkoutPrices.reload();
        throw error;
      }
    });
  }

  function checkoutResolved(selection) {
    if (!selection) {
      if (checkoutResult === 'cancelled') changeParams(next => next.delete('checkout'));
      return;
    }
    setWhiteLabel(selection.whiteLabel);
    setCapacity(selection.capacityPacks);
    action.clearError();
    portalAction.clearError();
    changeParams(next => {
      for (const key of ['checkout', 'session_id', 'addons', 'planChange', 'feature', 'minimum']) next.delete(key);
      next.set('plan', selection.plan);
      next.set('cycle', selection.interval === 'year' ? 'annual' : 'monthly');
      next.set('upgrade', 'true');
    });
  }

  function refreshBilling() {
    onRefresh();
    status.reload();
    planChange.reload();
    setInvoiceRevision(revision => revision + 1);
  }

  function refreshFromPage() {
    refreshBilling();
    if (checkoutReturned) setCheckoutRevision(revision => revision + 1);
  }

  return (
    <>
      <ProductSectionHeader title="Billing & usage">Manage the plan and submission allowance for {workspace.name}.</ProductSectionHeader>
      {!showUpgrade && action.error?.status === 409 && <ProductNotice error={action.error} />}
      {checkoutReturned && canPay && <CheckoutReturnStatus key={returnedSession || 'legacy'} workspace={workspace}
        sessionId={returnedSession} revision={checkoutRevision} onRefresh={refreshBilling} onDismiss={() => changeParams(next => {
          next.delete('checkout');
          next.delete('session_id');
        })} />}
      {portalReturn && showPortal && <p className="product-inline-note" role="status">Billing changes may take a moment to appear after you return from Stripe.</p>}
      {checkoutResult === 'cancelled' && <p className="product-inline-note" role="status">You returned from checkout without completing it.</p>}
      <div className="product-billing-overview">
        <section className="product-panel">
          <div className="product-panel-heading">
            <div><h2>Current subscription</h2><p>{workspace.hasSubscription ? 'Manage payments and invoices in the billing portal.' : 'Subscription for this workspace'}</p></div>
            <span className="product-icon-tile" data-color="gold"><CreditCard size={21} aria-hidden="true" /></span>
          </div>
          <CurrentSubscription subscription={subscription} workspacePlan={workspace.plan} loading={status.loading}>
            <div className="product-actions">
              <ProductButton onClick={showPlans}>{canManage && !workspace.hasSubscription ? 'Upgrade plan' : 'Compare plans'}</ProductButton>
              {canShowAgencyChange && <ProductButton styleType="secondary" disabled={billingBusy} onClick={openAgencyChange}>
                {agencyChange.state === 'pending' ? 'Resume Agency upgrade' : 'Review Agency upgrade'}
              </ProductButton>}
              <ProductButton styleType="secondary" onClick={() => changeParams(next => next.set('addons', 'true'))}><Plus size={16} aria-hidden="true" /> Add-ons</ProductButton>
              {showPortal && <ProductButton styleType="secondary" onClick={() => setShowBillingDetails(true)}>Billing information</ProductButton>}
              {showPortal && <ProductButton styleType="secondary" disabled={billingBusy} onClick={openPortal}>
                {workspace.hasSubscription ? 'Manage subscription' : 'Billing portal'}
              </ProductButton>}
              {canPay && (checkoutReturned || (showPortal && (workspace.hasSubscription || portalReturn))) &&
                <ProductButton styleType="secondary" disabled={billingBusy || status.loading} onClick={refreshFromPage}>Refresh billing</ProductButton>}
            </div>
          </CurrentSubscription>
          {showPortal && (portalAction.error || subscription?.portalPlanChangesRestricted) &&
            <SubscriptionPlanSupport portalUnavailable={Boolean(portalAction.error)} otherChanges={canShowAgencyChange} />}
          {status.error && <ProductNotice error={status.error} />}
          {showPortal && !workspace.hasSubscription && !checkoutReturned && <PendingCheckout workspaceId={workspace.id} returned={checkoutResult === 'cancelled'}
            onRefresh={onRefresh} onResolved={checkoutResolved} />}
          {workspace.whiteLabel && <p className="product-inline-note">Email branding removal is active.</p>}
          {ownedPacks.length > 0 && <ul className="product-upgrade-benefits" aria-label="Active capacity add-ons">{ownedPacks.map(([sku, quantity]) => {
            const addon = addons.find(item => item.sku === sku);
            return addon && <li key={sku}>{addon.label} × {quantity.toLocaleString()}</li>;
          })}</ul>}
        </section>
        <UsageCard workspace={workspace} />
      </div>
      {showPortal && <InvoiceHistory key={invoiceRevision} workspaceId={workspace.id} />}
      <WorkspaceProcessingAgreement available={capabilities?.dpaDownload} dated={capabilities?.dpaDated} />
      {showPortal && showBillingDetails && <WorkspaceBillingDetails key={workspace.id} workspaceId={workspace.id} onClose={() => setShowBillingDetails(false)} />}
      {showAddons && (workspace.hasSubscription
        ? <SubscriptionAddonsDialog workspaceId={workspace.id} canPay={canPay} canManage={canManage} onClose={closeAddons} target={addOnTarget}
            onPortal={openPortal}
            onUpdate={refreshBilling} />
        : <CheckoutAddonsDialog canManage={canManage} canPay={canPay} canEdit={canSetCheckoutAddons} interval={interval} onInterval={setBillingCycle}
            prices={checkoutPrices} rates={addonRates} whiteLabel={whiteLabel} onWhiteLabel={setWhiteLabel}
            capacity={capacity} onCapacity={setCapacity} enabled={addonsEnabled} invalidCapacity={invalidCapacity}
            onClose={closeAddons} onContinue={continueToPlans} target={addOnTarget} returnToPlans={wantsUpgrade && canSetCheckoutAddons} />)}
      {showUpgrade && (
        <UpgradePlansDialog workspace={workspace} feature={params.get('feature')} minimum={params.get('minimum')} interval={interval}
          onInterval={setBillingCycle}
          selectedPlan={selectedPlan} canPay={canPay} busy={billingBusy} error={action.error?.status === 409 ? action.error : null}
          portalPlanChangesRestricted={subscription?.portalPlanChangesRestricted} portalError={portalAction.error}
          onCheckout={startCheckout} onPortal={openPortal} onClose={closePlans} invalidCapacity={invalidCapacity}
          checkoutPrices={checkoutPrices} selectedAddons={checkoutAddons}
          agencyChange={agencyChange} onAgencyChange={openAgencyChange}
          checkoutAddons={canSetCheckoutAddons && <CheckoutAddonSummary selected={checkoutAddons} prices={checkoutPrices} interval={interval}
            busy={billingBusy} onEdit={() => changeParams(next => next.set('addons', 'true'))} />} />
      )}
      {showPlanChange && <AgencyUpgradeFlow key={workspace.id} workspace={workspace} availability={planChange}
        onClose={closeAgencyChange} onRefresh={refreshBilling} onPortal={openPortal} portalBusy={portalAction.busy} />}
    </>
  );
}

export default function WorkspaceBilling({ session, onSession, onRefresh }) {
  const [params] = useSearchParams();
  const requested = params.get('workspace');
  const toast = useToast();
  const switchAction = useProductAction(toast.error);
  if (!requested || requested === session.workspace.id) return <BillingPage session={session} onRefresh={onRefresh} />;
  const target = session.workspaces.find(workspace => workspace.id === requested && workspace.role === 'owner');

  function openBilling() {
    void switchAction.run(async () => {
      const next = await productApi('/workspace/switch', { method: 'POST', body: { id: target.id } });
      onSession(next);
      toast.success(`Opened billing for ${target.name}.`);
    });
  }

  return <section className="product-panel">
    <h1>{target ? `Open billing for ${target.name}` : 'Billing link unavailable'}</h1>
    <p>{target ? 'This billing link belongs to a different workspace.' : 'Only the workspace owner can open this billing link.'}</p>
    <div className="product-actions">
      {target && <ProductButton disabled={switchAction.busy} onClick={openBilling}>Open workspace billing</ProductButton>}
      <ProductLink styleType="secondary" to="/app/billing">Current workspace billing</ProductLink>
    </div>
  </section>;
}
