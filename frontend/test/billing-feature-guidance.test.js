import assert from 'node:assert/strict';
import { test } from 'node:test';
import { featurePlanOptions } from '../src/product/billing-features.js';
import { workspaceBillingPath } from '../src/product/billing-workspace.js';

test('billing identifies Starter benefits and suggests an eligible self-serve plan', () => {
  const workspace = { plan: 'free' };
  const sheets = featurePlanOptions('google-sheets', workspace);
  assert.equal(sheets.byPlan.free, null);
  assert.equal(sheets.byPlan.starter, 'Google Sheets delivery when configured');
  assert.equal(sheets.suggested.id, 'pro');

  const attachments = featurePlanOptions('attachments', workspace);
  assert.equal(attachments.byPlan.starter, null);
  assert.equal(attachments.byPlan.pro, 'Up to 2 files, 5 MB each');
  assert.equal(featurePlanOptions('attachments', { plan: 'pro' }).suggested, null);
  assert.equal(featurePlanOptions('constructor', workspace), null);
});

test('capacity upgrades compare the actual need with the current and higher allowances', () => {
  const team = { plan: 'pro', linkedAddressLimit: 10, submissionLimit: 10_000, submissionHistoryDays: 365 };
  assert.equal(featurePlanOptions('submission-limit', team).suggested.id, 'business');
  assert.equal(featurePlanOptions('submission-history', team).suggested, null);
  assert.equal(featurePlanOptions('linked-emails', team).suggested.id, 'business');
  assert.equal(featurePlanOptions('linked-emails', { ...team, linkedAddressLimit: 35 }).suggested, null);

  const starter = { plan: 'starter' };
  assert.equal(featurePlanOptions('integration-limit', starter, '5').suggested.id, 'pro');
  assert.equal(featurePlanOptions('integration-limit', starter, '6').suggested.id, 'business');
  assert.equal(featurePlanOptions('integration-limit', starter, '11').suggested, null);
  assert.equal(featurePlanOptions('integration-limit', starter, 'invalid').suggested.id, 'pro');
});

test('upgrade and add-on links carry workspace context', () => {
  const url = new URL(workspaceBillingPath('/app/billing', 'workspace-id', { addons: 'linkedAddresses' }), 'https://forms.example');
  assert.equal(url.pathname, '/app/billing');
  assert.equal(url.searchParams.get('workspace'), 'workspace-id');
  assert.equal(url.searchParams.get('addons'), 'linkedAddresses');
  assert.equal(workspaceBillingPath('/app/billing', undefined, { feature: 'attachments' }), '/app/billing?feature=attachments');
});
