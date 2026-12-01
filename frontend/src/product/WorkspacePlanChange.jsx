import { ArrowUpRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { planName } from '../content/plans';
import { formatBillingAmount } from './billing-money';
import { ProductButton, ProductLoading, ProductNotice, useProductDate } from './components';
import WorkspaceDialog from './WorkspaceDialog';

const invoiceHosts = new Set(['invoice.stripe.com', 'pay.stripe.com']);
const renewalDateFormat = { dateStyle: 'medium' };

function hostedInvoiceLink(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && invoiceHosts.has(url.hostname)) return url.href;
  } catch { /* Payment remains accessible through Billing. */ }
  return null;
}

function PlanEstimate({ estimate, addons }) {
  const heading = useRef(null);
  const date = useProductDate(renewalDateFormat);
  const { from, to, adjustment, recurringTotal, interval, currency, nextBillingDate, addOns } = estimate;
  const price = amount => formatBillingAmount(amount, currency);

  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  return <section className="product-addon-review">
    <h3 ref={heading} tabIndex={-1}>Plan and charges</h3>
    <dl className="product-plan-change-summary">
      <div><dt>Current plan</dt><dd>{planName(from.plan)} · {price(from.unitAmount)} per {interval}</dd></div>
      <div><dt>New plan</dt><dd>{planName(to.plan)} · {price(to.unitAmount)} per {interval}</dd></div>
      <div><dt>Estimated recurring total</dt><dd>{price(recurringTotal)} per {interval}</dd></div>
      <div><dt>Next scheduled renewal</dt><dd><time dateTime={new Date(nextBillingDate).toISOString()}>{date(nextBillingDate)}</time></dd></div>
    </dl>
    {addOns.length > 0 && <div>
      <h4>Retained add-ons</h4>
      <ul>{addOns.map(({ sku, quantity, unitAmount }) => <li key={sku}>
        <span>{addons.find(addon => addon.sku === sku)?.label ?? sku} × {quantity.toLocaleString()}</span>
        <span>{price(unitAmount * quantity)} per {interval}</span>
      </li>)}</ul>
    </div>}
    <p className="product-addon-estimate">
      <strong>{adjustment < 0 ? 'Estimated credit for this billing period' : 'Estimated charge for this billing period'}</strong>
      <strong>{price(Math.abs(adjustment))}</strong>
    </p>
    <p>The estimate prorates the change for the rest of this billing period. Stripe applies your balance to the invoice. The new plan takes effect after Stripe confirms the change.</p>
  </section>;
}

export default function WorkspacePlanChange({
  estimate, outcome, loading, busy, error, planActive = false, onClose, onConfirm, onReview, onRefresh, onPortal,
  onSupport, addons = [],
}) {
  const [expiredQuote, setExpiredQuote] = useState(null);
  const confirmationId = useId();
  const quote = estimate?.quote;
  const expiresAt = estimate?.expiresAt;
  const expired = Boolean(quote && (expiredQuote === quote || expiresAt <= Date.now()));
  const stale = expired || error?.status === 409;
  const status = planActive ? 'active' : outcome?.status;
  const pending = status === 'pending';
  const processing = status === 'processing';
  const applied = status === 'applied';
  const invoiceUrl = pending ? hostedInvoiceLink(outcome?.invoiceUrl) : null;
  const reviewable = !status && !loading && (!estimate || stale);
  const confirmable = estimate && !stale && ((!status && !error) || processing);

  useEffect(() => {
    if (!quote || !expiresAt || expiresAt <= Date.now()) return undefined;
    const timer = window.setTimeout(() => setExpiredQuote(quote), expiresAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [quote, expiresAt]);

  return <WorkspaceDialog title={status ? 'Agency upgrade' : 'Review Agency upgrade'}
    description={status ? undefined : 'Review estimated charges before confirming this subscription change.'}
    onClose={onClose} busy={busy}>
    {close => <>
      {loading && <ProductLoading label="Preparing your upgrade estimate…" />}
      {error && <ProductNotice error={error} />}
      {status === 'active' && <ProductNotice>Your workspace is on Agency.</ProductNotice>}
      {applied && <p className="product-inline-note" role="status">Stripe applied your upgrade. Agency access will appear after billing sync.</p>}
      {pending && <p className="product-inline-note" role="status">Stripe is waiting for payment. Your workspace stays on its current plan until the upgrade is confirmed.</p>}
      {processing && <p className="product-inline-note" role="status">Stripe is checking your upgrade. Check the status before starting another change.</p>}
      {estimate && (!status || processing) && <PlanEstimate estimate={estimate} addons={addons} />}
      {reviewable && expired && <p className="product-inline-note" role="status">This estimate expired. Review the current amounts before confirming.</p>}
      {confirmable && !processing && <p className="product-inline-note" id={confirmationId}>
        By confirming, you authorize Stripe to change your plan and charge your saved payment method for the billing adjustment if payment is due.
      </p>}
      <div className="product-actions product-plan-change-actions">
        <ProductButton styleType="secondary" onClick={close} disabled={busy}>{status === 'active' ? 'Done' : status ? 'Close' : 'Cancel'}</ProductButton>
        {onSupport && error && !loading && <ProductButton styleType="text" onClick={() => onSupport(close)} disabled={busy}>Contact support</ProductButton>}
        {pending && !invoiceUrl && onPortal && <ProductButton styleType="text" onClick={onPortal} disabled={busy}>Open billing portal</ProductButton>}
        {(pending || processing || applied) && onRefresh && <ProductButton styleType="secondary" onClick={onRefresh} disabled={busy}>Check status</ProductButton>}
        {invoiceUrl && <a className="product-button product-button-primary" href={invoiceUrl} target="_blank" rel="noopener noreferrer">
          Pay invoice in Stripe <ArrowUpRight size={16} aria-hidden="true" />
        </a>}
        {reviewable && onReview && <ProductButton onClick={onReview} disabled={busy}>
          {estimate ? 'Review updated estimate' : 'Review upgrade'}
        </ProductButton>}
        {confirmable && <ProductButton disabled={busy || loading} aria-describedby={processing ? undefined : confirmationId}
          onClick={() => { if (expiresAt > Date.now()) onConfirm(quote); }}>
          {busy ? 'Confirming…' : processing ? 'Retry same confirmation' : 'Confirm Agency upgrade'}
        </ProductButton>}
      </div>
    </>}
  </WorkspaceDialog>;
}
