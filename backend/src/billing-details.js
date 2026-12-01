import { z } from "zod";
import { consume, emailSchema, HttpError, parse } from "./primitives.js";

const registrationField = "Company registration number";
const addressFields = ["line1", "line2", "city", "state", "postal_code", "country"];
const taxIdLimit = 5;
const field = length => z.string().trim().max(length).regex(/^[^\x00-\x1f\x7f]*$/);
const addressSchema = z.strictObject({
  line1: field(150), line2: field(150), city: field(100), state: field(100),
  postal_code: field(20), country: z.string().trim().toUpperCase().regex(/^(?:[A-Z]{2})?$/),
});
const detailSchema = z.strictObject({
  email: emailSchema.optional(),
  name: field(150).min(1).optional(),
  registrationNumber: field(30).optional(),
  address: addressSchema.optional(),
});
const taxSchema = z.strictObject({
  type: z.string().trim().toLowerCase().regex(/^[a-z]{2}(?:_[a-z0-9]{1,12}){1,3}$/),
  value: field(64).min(1),
});
const taxIdSchema = z.string().regex(/^txi_[a-zA-Z0-9_]{1,128}$/);
const draftSchema = z.strictObject({ invoiceId: z.string().regex(/^in_[a-zA-Z0-9_]{1,128}$/) });
const applyDraftSchema = draftSchema.extend({ savedRegistrationNumber: field(30).optional(), draftRegistrationNumber: field(30).optional() });
const issuedStatuses = new Set(["open", "paid", "uncollectible", "void"]);

function registration(fields) {
  return fields?.find(item => item.name === registrationField)?.value ?? "";
}

function withRegistration(fields, value) {
  const customFields = (fields ?? []).filter(item => item.name !== registrationField);
  if (value) customFields.push({ name: registrationField, value });
  if (customFields.length > 4) {
    throw new HttpError(409, "All four Stripe invoice fields are in use. Contact support to make room for a registration number.");
  }
  return customFields.length ? customFields : "";
}

function billingAddress(address) {
  return Object.fromEntries(addressFields.map(key => [key, address?.[key] ?? ""]));
}

function billingDetails(customer) {
  return {
    name: customer.name ?? "",
    email: customer.email ?? "",
    address: billingAddress(customer.address),
    registrationNumber: registration(customer.invoice_settings?.custom_fields),
  };
}

function invoiceBillingDetails(invoice) {
  const taxIds = (invoice.customer_tax_ids ?? []).filter(item => typeof item?.type === "string" && typeof item.value === "string" && item.value)
    .map(({ type, value }) => ({ type, value }));
  return {
    name: invoice.customer_name ?? "",
    email: invoice.customer_email ?? "",
    address: billingAddress(invoice.customer_address),
    registrationNumber: registration(invoice.custom_fields),
    taxIds,
  };
}

function taxId(data) {
  const verification = ["pending", "verified", "unverified", "unavailable"];
  return {
    id: data.id, type: data.type, value: data.value,
    verification: verification.includes(data.verification?.status) ? data.verification.status : null,
  };
}

export function registerBillingDetails({ router, auth, store, stripe, configured, provider, safeInvoiceUrl, requireWorkspace }) {
  const { db } = store;
  const { requireSession, requireOwner, protectMutation } = auth;
  const customerForWorkspace = db.prepare("SELECT stripe_customer FROM workspaces WHERE id = ?");
  const route = "/billing/details";

  async function withCustomer(req, _res, next) {
    requireWorkspace(req.actor, req.query.workspace);
    const { workspace } = req.actor;
    const customerId = (await customerForWorkspace.get(workspace))?.stripe_customer;
    if (!customerId) throw new HttpError(404, "This workspace does not have a billing account yet.");
    await consume(db, "billing-details:" + workspace, 40, 60_000);
    req.billingCustomerId = customerId;
    next();
  }

  const read = [requireSession, requireOwner, configured, withCustomer];
  const write = [protectMutation, ...read];

  function checkedCustomer(data, req) {
    if (!data || data.deleted || data.id !== req.billingCustomerId ||
        (data.metadata?.workspaceId && data.metadata.workspaceId !== req.actor.workspace)) {
      throw new HttpError(404, "The Stripe billing account for this workspace could not be found.");
    }
    return data;
  }

  async function customer(req) {
    return checkedCustomer(await provider(() => stripe.customers.retrieve(req.billingCustomerId)), req);
  }

  async function providerWrite(operation, invalidMessage) {
    return provider(async () => {
      try {
        return await operation();
      } catch (error) {
        if (error.statusCode === 400 && error.type === "StripeInvalidRequestError") {
          throw new HttpError(400, invalidMessage);
        }
        if (error.code === "resource_missing") throw new HttpError(404, "The Stripe billing record could not be found.");
        throw error;
      }
    });
  }

  async function taxIds(req) {
    const page = await provider(() => stripe.customers.listTaxIds(req.billingCustomerId, { limit: taxIdLimit }));
    return page.data.filter(item => taxIdSchema.safeParse(item.id).success &&
      (item.customer?.id ?? item.customer) === req.billingCustomerId && typeof item.value === "string");
  }

  async function latestInvoice(req) {
    const page = await provider(() => stripe.invoices.list({ customer: req.billingCustomerId, limit: 1 }));
    const invoice = page.data[0];
    if (!invoice || (invoice.customer?.id ?? invoice.customer) !== req.billingCustomerId ||
        !draftSchema.shape.invoiceId.safeParse(invoice.id).success) return null;
    return invoice;
  }

  router.get(route, ...read, async (req, res) => {
    res.json(billingDetails(await customer(req)));
  });

  router.patch(route, ...write, async (req, res) => {
    const { email, name, registrationNumber, address } = parse(detailSchema, req.body);
    const current = await customer(req);
    const fields = current.invoice_settings?.custom_fields;
    const update = {};
    if (name !== undefined && name !== current.name) update.name = name;
    if (email !== undefined && email !== current.email) update.email = email;
    if (address !== undefined && addressFields.some(key => address[key] !== (current.address?.[key] ?? ""))) {
      if (!address.country && Object.values(address).some(Boolean)) {
        throw new HttpError(400, "Enter a two-letter country code for the billing address.");
      }
      update.address = Object.values(address).some(Boolean) ? address : "";
    }
    if (registrationNumber !== undefined && registrationNumber !== registration(fields)) {
      update.invoice_settings = { custom_fields: withRegistration(fields, registrationNumber) };
    }
    const result = Object.keys(update).length
      ? await providerWrite(() => stripe.customers.update(current.id, update), "Stripe rejected the billing details. Check the email and address, then try again.")
      : current;
    res.json(billingDetails(checkedCustomer(result, req)));
  });

  router.get(route + "/tax-ids", ...read, async (req, res) => {
    res.json({ taxIds: (await taxIds(req)).map(taxId), limit: taxIdLimit });
  });

  router.post(route + "/tax-ids", ...write, async (req, res) => {
    const input = parse(taxSchema, req.body);
    const current = await taxIds(req);
    const existing = current.find(item => item.type === input.type && item.value.toUpperCase() === input.value.toUpperCase());
    if (existing) return res.json({ taxId: taxId(existing) });
    if (current.length >= taxIdLimit) throw new HttpError(409, "Remove a tax ID before adding another. Stripe supports up to five.");
    const added = await providerWrite(() => stripe.customers.createTaxId(req.billingCustomerId, input),
      "Stripe rejected this tax ID. Check the country, ID type, and number.");
    if (!taxIdSchema.safeParse(added?.id).success || (added.customer?.id ?? added.customer) !== req.billingCustomerId) {
      throw new HttpError(502, "Stripe did not confirm the tax ID was saved.");
    }
    res.status(201).json({ taxId: taxId(added) });
  });

  router.delete(route + "/tax-ids/:taxId", ...write, async (req, res) => {
    const id = parse(taxIdSchema, req.params.taxId);
    const removed = await providerWrite(() => stripe.customers.deleteTaxId(req.billingCustomerId, id), "Stripe could not remove this tax ID.");
    if (removed?.deleted !== true || removed.id !== id) throw new HttpError(502, "Stripe did not confirm the tax ID was removed.");
    res.status(204).end();
  });

  router.get(route + "/latest-draft", ...read, async (req, res) => {
    const invoice = await latestInvoice(req);
    if (invoice?.status === "draft") {
      const saved = await customer(req);
      return res.json({ draft: {
        id: invoice.id, created: invoice.created * 1000,
        registrationNumber: registration(invoice.custom_fields),
        savedRegistrationNumber: registration(saved.invoice_settings?.custom_fields),
        billing: invoiceBillingDetails(invoice),
      } });
    }
    if (!issuedStatuses.has(invoice?.status)) return res.json({ draft: null });
    await customer(req);
    res.json({ draft: null, issued: {
      number: invoice.number ?? null, created: invoice.created * 1000, billing: invoiceBillingDetails(invoice),
      hostedUrl: safeInvoiceUrl(invoice.hosted_invoice_url), pdfUrl: safeInvoiceUrl(invoice.invoice_pdf),
    } });
  });

  router.post(route + "/latest-draft", ...write, async (req, res) => {
    const { invoiceId, savedRegistrationNumber, draftRegistrationNumber } = parse(applyDraftSchema, req.body);
    const [current, invoice] = await Promise.all([customer(req), latestInvoice(req)]);
    if (invoice?.id !== invoiceId || invoice.status !== "draft") {
      throw new HttpError(409, "The latest invoice can no longer be edited here. Reload invoice status.");
    }
    const saved = registration(current.invoice_settings?.custom_fields);
    const onDraft = registration(invoice.custom_fields);
    if ((savedRegistrationNumber !== undefined && savedRegistrationNumber !== saved) ||
        (onDraft !== saved && draftRegistrationNumber !== undefined && draftRegistrationNumber !== onDraft)) {
      throw new HttpError(409, "The registration number changed. Reload invoice status to review the latest values.");
    }
    if (saved !== onDraft) {
      const fields = withRegistration(invoice.custom_fields, saved);
      const updated = await providerWrite(() => stripe.invoices.update(invoice.id, { custom_fields: fields }),
        "Stripe could not update this draft invoice. It may already be finalized.");
      if (updated?.id !== invoice.id || (updated.customer?.id ?? updated.customer) !== req.billingCustomerId ||
          updated.status !== "draft" || registration(updated.custom_fields) !== saved) {
        throw new HttpError(409, "Stripe did not confirm the latest draft update. Reload billing details.");
      }
    }
    res.json({ updated: true });
  });
}
