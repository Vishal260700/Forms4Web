import { Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction, useProductResource } from './api';
import { workspaceBillingPath } from './billing-workspace';
import { ProductButton, ProductConfirm, ProductLoading, ProductNotice, useProductDate } from './components';
import { useToast } from './Toast';
import WorkspaceDialog from './WorkspaceDialog';
import { UserJotButton } from './WorkspaceUserJot';

const path = '/billing/details';
const invoiceDate = { dateStyle: 'medium' };
const billingAddress = [
  ['line1', 'Street address', 'address-line1', 150],
  ['line2', 'Apartment or suite', 'address-line2', 150],
  ['city', 'City', 'address-level2', 100],
  ['state', 'State, province, or region', 'address-level1', 100],
  ['postal_code', 'Postal code', 'postal-code', 20],
  ['country', 'Country code', 'country', 2],
];
const taxTypes = {
  au_abn: 'Australia ABN',
  br_cnpj: 'Brazil CNPJ',
  ca_bn: 'Canada business number',
  ca_gst_hst: 'Canada GST/HST',
  eu_vat: 'European Union VAT',
  gb_vat: 'United Kingdom VAT',
  in_gst: 'India GSTIN',
  jp_trn: 'Japan TRN',
  mx_rfc: 'Mexico RFC',
  nz_gst: 'New Zealand GST',
  sg_gst: 'Singapore GST',
  us_ein: 'United States EIN',
};
const verificationLabels = {
  pending: 'Verification pending',
  verified: 'Verified',
  unverified: 'Unverified',
  unavailable: 'Verification unavailable',
};
const supportedTaxTypes = 'https://docs.stripe.com/api/tax_ids/customer_create#customer_create_tax_id-type';

function isBillingInputError(error) {
  return [400, 422].includes(error?.status);
}

function CustomerDetailsForm({ workspaceId, saved, onSaved }) {
  const toast = useToast();
  const action = useProductAction(error => {
    if (!isBillingInputError(error)) toast.error(error);
  });
  const countryHint = useId();

  function save(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body = {};
    for (const key of ['email', 'name', 'registrationNumber']) {
      const value = fields.get(key).trim();
      if (value !== saved[key]) body[key] = value;
    }
    const address = Object.fromEntries(billingAddress.map(([key]) => [key, fields.get(key).trim()]));
    if (Object.keys(address).some(key => address[key] !== saved.address[key])) body.address = address;
    void action.run(async () => {
      const updated = await productApi(workspaceBillingPath(path, workspaceId), { method: 'PATCH', body });
      toast.success('Billing information saved.');
      onSaved(updated);
    });
  }

  return (
    <form className="product-fields" onSubmit={save}>
      <div className="product-billing-details-grid">
        <label>Billing email<input name="email" type="email" autoComplete="billing email" maxLength={254} required defaultValue={saved.email} /></label>
        <label>Business name<input name="name" autoComplete="organization" maxLength={150} required defaultValue={saved.name} /></label>
        <label>Company registration number<span className="product-field-hint">Optional</span><input name="registrationNumber" maxLength={30} defaultValue={saved.registrationNumber} /></label>
      </div>
      <fieldset className="product-billing-address">
        <legend>Billing address</legend>
        <div className="product-billing-details-grid">
          {billingAddress.map(([key, label, autocomplete, maxLength]) => (
            <label key={key}>{label}
              <input name={key} autoComplete={`billing ${autocomplete}`} maxLength={maxLength}
                defaultValue={saved.address[key]} pattern={key === 'country' ? '[A-Za-z]{2}' : undefined}
                aria-describedby={key === 'country' ? countryHint : undefined} />
              {key === 'country' && <span id={countryHint} className="product-field-hint">Use a two-letter code such as IN, GB, or US.</span>}
            </label>
          ))}
        </div>
      </fieldset>
      {isBillingInputError(action.error) && <ProductNotice error={action.error} />}
      <div className="product-actions"><ProductButton type="submit" disabled={action.busy}>{action.busy ? 'Saving…' : 'Save billing information'}</ProductButton></div>
    </form>
  );
}

function TaxIdRow({ workspaceId, taxId, onRemoved }) {
  const toast = useToast();
  const action = useProductAction(toast.error);
  const { id, type, value, verification } = taxId;

  function remove() {
    return action.run(async () => {
      await productApi(workspaceBillingPath(`${path}/tax-ids/${encodeURIComponent(id)}`, workspaceId), { method: 'DELETE' });
      onRemoved();
    });
  }

  return (
    <li>
      <div className="product-row-grow">
        <strong>{taxTypes[type] ?? type.replaceAll('_', ' ').toUpperCase()}</strong>
        <small>{value}</small>
      </div>
      {verification && <span className="product-pill" data-state={verification === 'verified' ? 'good' : undefined}>{verificationLabels[verification]}</span>}
      <ProductConfirm title="Remove this tax ID?" description="Stripe will remove this ID from your customer record for future invoices."
        confirmText="Remove tax ID" triggerIcon={Trash2} triggerLabel={`Remove tax ID ending in ${value.slice(-4)}`}
        onConfirm={remove} busy={action.busy} />
    </li>
  );
}

function TaxIds({ workspaceId, resource, onChanged }) {
  const toast = useToast();
  const action = useProductAction(error => {
    if (!isBillingInputError(error)) toast.error(error);
  });
  const [type, setType] = useState('');
  const taxIds = resource.data?.taxIds;

  function add(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void action.run(async () => {
      await productApi(workspaceBillingPath(path + '/tax-ids', workspaceId), {
        method: 'POST',
        body: { type: type === 'other' ? fields.get('otherType') : type, value: fields.get('value') },
      });
      form.reset();
      setType('');
      toast.success('Tax ID saved in Stripe.');
      resource.reload();
      onChanged();
    });
  }

  return (
    <section className="product-billing-details-section">
      <h3>VAT and tax IDs</h3>
      <p>Stripe uses these IDs on your invoices. Verification status comes from Stripe.</p>
      <ProductNotice error={resource.error} />
      {resource.loading && <ProductLoading label="Loading tax IDs…" />}
      {resource.error && <div className="product-actions"><ProductButton styleType="secondary" onClick={resource.reload}>Reload tax IDs</ProductButton></div>}
      {taxIds?.length > 0 && <ul className="product-team-list product-invoice-list">
        {taxIds.map(taxId => <TaxIdRow key={taxId.id} workspaceId={workspaceId} taxId={taxId} onRemoved={() => {
          toast.success('Tax ID removed from Stripe.');
          resource.reload();
          onChanged();
        }} />)}
      </ul>}
      {taxIds?.length < resource.data?.limit && <form className="product-fields" onSubmit={add}>
        {isBillingInputError(action.error) && <ProductNotice error={action.error} />}
        <div className="product-billing-details-grid">
          <label>Tax ID type
            <SelectField name="type" required value={type} onValueChange={setType} options={[
              { value: '', label: 'Select a type' },
              ...Object.entries(taxTypes).map(([value, label]) => ({ value, label })),
              { value: 'other', label: 'Other Stripe type' },
            ]} />
          </label>
          {type === 'other' && <label>Stripe type code
            <input name="otherType" placeholder="ca_pst_bc" maxLength={42} autoCapitalize="none" spellCheck={false} required />
            <span className="product-field-hint"><a href={supportedTaxTypes} target="_blank" rel="noreferrer">Find your type code in Stripe’s list</a></span>
          </label>}
          <label>Tax ID number<input name="value" required maxLength={64} /></label>
        </div>
        <div className="product-actions"><ProductButton type="submit" styleType="secondary" disabled={action.busy}>{action.busy ? 'Saving…' : 'Add tax ID'}</ProductButton></div>
      </form>}
      {taxIds?.length === resource.data?.limit && taxIds && <p className="product-inline-note">Stripe supports up to five tax IDs per billing account.</p>}
    </section>
  );
}

function InvoiceBillingSnapshot({ billing, saved, taxIds }) {
  const address = value => billingAddress.map(([key]) => value[key]).filter(Boolean).join(', ');
  const taxValues = records => records?.map(({ type, value }) => `${taxTypes[type] ?? type.toUpperCase()} ${value}`).sort().join(', ');
  const fields = [
    ['Business name', billing.name, saved.name],
    ['Billing email', billing.email, saved.email],
    ['Company registration number', billing.registrationNumber, saved.registrationNumber],
    ['Billing address', address(billing.address), address(saved.address)],
    ['VAT and tax IDs', taxValues(billing.taxIds), taxValues(taxIds)],
  ];
  return <details className="product-invoice-snapshot">
    <summary>Review billing details on this invoice</summary>
    <dl className="product-invoice-registration" aria-label="Billing details on this invoice">
      {fields.map(([label, onInvoice, savedValue]) => <div key={label}>
        <dt>{label}</dt><dd>{onInvoice || 'Blank'}</dd>
        {savedValue !== undefined && savedValue !== onInvoice && <dd className="product-field-hint">Saved value {savedValue || 'blank'}</dd>}
      </div>)}
    </dl>
  </details>;
}

function LatestInvoice({ workspaceId, saved, taxIds, onOpenSupport }) {
  const invoicePath = workspaceBillingPath(path + '/latest-draft', workspaceId);
  const resource = useProductResource(invoicePath, workspaceId);
  const toast = useToast();
  const action = useProductAction(error => {
    if (error.status !== 409) toast.error(error);
  });
  const format = useProductDate(invoiceDate);
  const draft = resource.data?.draft;
  const issued = resource.data?.issued;
  const invoiceBilling = (draft || issued)?.billing;
  const registrationChanged = draft && draft.registrationNumber !== draft.savedRegistrationNumber;
  const stale = action.error?.status === 409;

  function sync() {
    void action.run(async () => {
      await productApi(invoicePath, { method: 'POST', body: {
        invoiceId: draft.id,
        savedRegistrationNumber: draft.savedRegistrationNumber,
        draftRegistrationNumber: draft.registrationNumber,
      } });
      toast.success('The latest draft uses your saved company registration number.');
      resource.reload();
    });
  }

  return (
    <section className="product-billing-details-section">
      <h3>Latest invoice</h3>
      <ProductNotice error={resource.error || (stale ? action.error : null)} />
      {resource.loading && <ProductLoading label="Checking invoice status…" />}
      {(resource.error || action.error) && <div className="product-actions"><ProductButton styleType="secondary" onClick={() => { action.clearError(); resource.reload(); }}>Reload invoice status</ProductButton></div>}
      {draft && <>
        <p>The invoice created {format(draft.created)} is still a draft. Stripe uses your saved contact details and tax IDs until it finalizes.</p>
        {registrationChanged ? <>
          <dl className="product-invoice-registration" aria-label="Company registration number">
            <div><dt>On this draft</dt><dd>{draft.registrationNumber || 'Blank'}</dd></div>
            <div><dt>Saved in billing information</dt><dd>{draft.savedRegistrationNumber || 'Blank'}</dd></div>
          </dl>
          <div className="product-actions"><ProductButton styleType="secondary" disabled={action.busy || stale} onClick={sync}>{action.busy ? 'Applying…' : 'Apply registration number to draft'}</ProductButton></div>
        </> : <p className="product-field-hint">The draft already matches your saved company registration number.</p>}
      </>}
      {issued && <>
        <p>{issued.number ? `Invoice ${issued.number}` : 'The latest invoice'}, created {format(issued.created)}, has been issued.</p>
        <p>Saved changes apply to future invoices. Ask support if you need a correction to this invoice.</p>
        <div className="product-actions">
          {issued.hostedUrl && <a className="product-button product-button-secondary" href={issued.hostedUrl} target="_blank" rel="noreferrer">View invoice in Stripe</a>}
          {issued.pdfUrl && <a className="product-button product-button-text" href={issued.pdfUrl} target="_blank" rel="noreferrer">Download invoice PDF</a>}
          <UserJotButton styleType="secondary" onBeforeOpen={onOpenSupport}
            target={{ to: 'messages', compose: { text: 'I need help correcting an issued invoice.' } }}>Contact support</UserJotButton>
        </div>
      </>}
      {invoiceBilling && <InvoiceBillingSnapshot billing={invoiceBilling} saved={saved} taxIds={taxIds} />}
      {resource.data && !draft && !issued && <p>No invoices yet. Your saved billing information will appear on future invoices.</p>}
    </section>
  );
}

export default function WorkspaceBillingDetails({ workspaceId, onClose }) {
  const resource = useProductResource(workspaceBillingPath(path, workspaceId), workspaceId);
  const taxes = useProductResource(workspaceBillingPath(path + '/tax-ids', workspaceId), workspaceId);
  const [saved, setSaved] = useState(null);
  const [invoiceRevision, setInvoiceRevision] = useState(0);
  const current = saved ?? resource.data;

  function refreshInvoice() {
    setInvoiceRevision(revision => revision + 1);
  }

  function updateDetails(details) {
    if (details.name !== current?.name || details.email !== current?.email || details.registrationNumber !== current?.registrationNumber ||
        billingAddress.some(([key]) => details.address[key] !== current?.address[key])) refreshInvoice();
    setSaved(details);
  }

  return (
    <WorkspaceDialog title="Billing information" description="Update the business details used on your Stripe invoices." onClose={onClose} size="medium"
      footer={close => <ProductButton styleType="secondary" onClick={close}>Close</ProductButton>}>
      {close => <>
        <ProductNotice error={resource.error} />
        {resource.loading && <ProductLoading label="Loading billing information…" />}
        {resource.error && <div className="product-actions"><ProductButton styleType="secondary" onClick={resource.reload}>Reload billing information</ProductButton></div>}
        {current && <>
          <CustomerDetailsForm workspaceId={workspaceId} saved={current} onSaved={updateDetails} />
          <TaxIds workspaceId={workspaceId} resource={taxes} onChanged={refreshInvoice} />
          <LatestInvoice key={invoiceRevision} workspaceId={workspaceId} saved={current} taxIds={taxes.data?.taxIds} onOpenSupport={close} />
        </>}
      </>}
    </WorkspaceDialog>
  );
}
