import { plans } from '../content/plans.js';

const enabledOnPaid = plan => plan.integrations > 0;
const enabledOnPro = plan => plan.apiKeys;
const available = (title, description, supports, detail = () => title) => ({
  title, description, benefit: (plan, workspace, current, minimum) => supports(plan, workspace, current, minimum) ? detail(plan) : null,
});
const replies = available('Automatic replies', 'Send a custom email to people after they submit your form.', plan => plan.autoresponders);

const features = {
  airtable: available('Airtable delivery', 'Save each submission as a record in an Airtable table.', enabledOnPaid),
  'api-keys': available('Submissions API', 'Use scoped API keys to read form and submission data from your own services.', enabledOnPro),
  attachments: available('File attachments', 'Accept files through your form and review them alongside each submission.', plan => Boolean(plan.files),
    plan => `Up to ${plan.files}`),
  autoresponder: replies,
  autoresponders: replies,
  captcha: available('More CAPTCHA providers', 'Choose from Cloudflare Turnstile, reCAPTCHA v2, and reCAPTCHA v3.', enabledOnPaid, () => 'Turnstile and reCAPTCHA v2/v3'),
  'custom-html': available('Custom HTML email', 'Build branded submission emails from the fields in your form.', enabledOnPro),
  'domain-restriction': available('Domain restrictions', 'Choose which sites can submit to your form in Settings.', enabledOnPaid),
  discord: available('Discord delivery', 'Post a notification in your Discord channel for each submission.', enabledOnPaid),
  'email-introduction': available('Email introductions', 'Write your own message or hide the introduction in submission notifications.', enabledOnPaid, () => 'Custom email introductions'),
  'email-recipients': available('Multiple email recipients', 'Send submissions to additional verified addresses, including CC and BCC.', plan => plan.recipients > 1,
    plan => `${plan.recipients} recipients per notification`),
  'email-templates': available('Pro email templates', 'Choose from the full gallery or design a custom HTML notification.', enabledOnPro, () => 'Premium templates and custom HTML'),
  'google-sheets': available('Google Sheets delivery', 'Add each accepted submission to a connected Google Sheet.', enabledOnPaid, () => 'Google Sheets delivery when configured'),
  'indefinite-retention': available('Indefinite submission storage', 'Set future submissions to be kept indefinitely. Your plan sets the inbox history window.',
    plan => plan.canRetainIndefinitely),
  integrations: available('Form integrations', 'Deliver each accepted submission to a connected destination.', enabledOnPaid, plan => `${plan.integrations} destinations per form`),
  'integration-limit': available('More integration destinations', 'Compare the number of destinations each plan allows per form.',
    (plan, _workspace, current, minimum) => plan.integrations >= Math.max(minimum, current.integrations + 1),
    plan => `${plan.integrations} destinations per form`),
  'linked-emails': available('More linked emails', 'Verify additional recipient addresses across your workspace.',
    (plan, workspace, current, minimum) => plan.linkedAddresses >= Math.max(minimum, (workspace.linkedAddressLimit ?? current.linkedAddresses) + 1),
    plan => `${plan.linkedAddresses} linked email slots`),
  notion: available('Notion delivery', 'Create a database entry in Notion for each submission.', enabledOnPaid),
  slack: available('Slack delivery', 'Post a notification in your Slack channel for each submission.', enabledOnPaid),
  'spam-history': available('Longer spam history', 'See up to 30 days of flagged submissions with a paid plan.', enabledOnPaid, () => '30 days of spam history'),
  'submission-history': available('Longer submission history', 'Get a longer window to review and export entries from your forms.',
    (plan, workspace, current) => plan.submissionHistoryDays > (workspace.submissionHistoryDays ?? current.submissionHistoryDays),
    plan => `${plan.submissionHistory} of submission history`),
  'submission-limit': available('More monthly submissions', 'Compare plans with a higher monthly submission allowance.',
    (plan, workspace, current) => plan.submissions > (workspace.submissionLimit ?? current.submissions),
    plan => `${plan.submissions.toLocaleString()} submissions per month`),
  team: available('Team access', 'Invite colleagues to view submissions or help manage this workspace’s forms.', plan => plan.teammateSeats > 0,
    plan => `${plan.teammateSeats} teammate seats`),
  telegram: available('Telegram delivery', 'Forward submissions to a Telegram chat or group.', enabledOnPaid),
  webhooks: available('Signed webhooks', 'Send submission data to an endpoint you control.', enabledOnPaid),
  'white-label': available('Email branding removal', 'Keep your submission notifications focused on your own brand.', enabledOnPro, () => 'Available as an add-on'),
};

export function featurePlanOptions(feature, workspace = {}, minimum) {
  if (!Object.hasOwn(features, feature)) return null;
  const quantity = Number(minimum);
  const needed = Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 0;
  const definition = features[feature];
  const current = plans.find(plan => plan.id === workspace.plan) ?? plans[0];
  const byPlan = Object.fromEntries(plans.map(plan => [plan.id, definition.benefit(plan, workspace, current, needed)]));
  const suggested = byPlan[current.id] ? null : plans.slice(plans.indexOf(current) + 1)
    .find(plan => plan.id !== 'starter' && byPlan[plan.id]) ?? null;
  return { title: definition.title, description: definition.description, byPlan, suggested };
}
