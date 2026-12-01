export const starterApplicationHref = '/contact?type=starter';

export const plans = [
  { id: 'free', name: 'Free', description: 'For personal sites and new projects.', monthly: 0, annual: 0, submissions: 250, teammateSeats: 0, submissionHistory: '30 days', submissionHistoryDays: 30, recipients: 1, linkedAddresses: 2, integrations: 0, tone: 'mint' },
  { id: 'starter', name: 'Starter', description: 'For students, early-stage teams, and nonprofits.', monthly: null, annual: 49, submissions: 5000, teammateSeats: 0, submissionHistory: '90 days', submissionHistoryDays: 90, recipients: 3, linkedAddresses: 5, integrations: 1, tone: 'blue' },
  { id: 'pro', name: 'Pro', description: 'For client work and growing teams.', monthly: 12, annual: 120, submissions: 10000, teammateSeats: 3, submissionHistory: '1 year', submissionHistoryDays: 365, canRetainIndefinitely: true, recipients: 5, linkedAddresses: 10, integrations: 5, files: '2 files, 5 MB each', attachmentStorage: '5 GB', apiKeys: true, autoresponders: true, tone: 'lavender' },
  { id: 'business', name: 'Agency', description: 'For agencies managing several sites.', monthly: 33, annual: 330, submissions: 20000, teammateSeats: 10, submissionHistory: '1 year', submissionHistoryDays: 365, canRetainIndefinitely: true, recipients: 10, linkedAddresses: 20, integrations: 10, files: '3 files, 10 MB each', attachmentStorage: '10 GB', apiKeys: true, autoresponders: true, tone: 'gold' },
];

export function planName(id) {
  return plans.find(plan => plan.id === id)?.name ?? id;
}

export function planPrice(plan, annual) {
  return plan.monthly === null || annual
    ? { amount: plan.annual, interval: 'year' }
    : { amount: plan.monthly, interval: 'month' };
}
