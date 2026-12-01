const contact = '/contact';
const privacy = '/privacy';
const abuse = '/report-abuse';
const publication = { operator: 'Vishal Agarwal', effectiveDate: '2026-12-05' };

export const policies = {
  terms: {
    title: 'Terms of service',
    summary: 'Responsibilities for operating forms and workspaces with Forms4Web.',
    publication,
    sections: [
      ['Using the service', 'Forms4Web gives website owners an endpoint for collecting form responses, an inbox for reviewing them, and tools for delivery and export. You are responsible for the websites, forms, and destinations you connect.'],
      ['Accounts and access', 'Sign in with a Google account you control. Only invite people authorized to view the submissions in your workspace. Protect your Google account, integration credentials, and API credentials. A public form key can appear in your website’s form.'],
      ['Plans and billing', 'The selected plan sets the workspace limits, submission history window, and available storage retention options. Paid subscriptions renew on the selected billing interval. Review the price, applicable tax, renewal date, and cancellation options at checkout or in workspace billing.'],
      ['Responsibility for form data', 'Choose fields appropriate for your purpose, tell visitors where their responses will go, and obtain any permission required for your use. Use the service in accordance with the acceptable use policy.'],
      ['Suspension and closure', 'The operator may restrict access when needed to address abuse, a security incident, or a legal obligation. Export submissions you need before closing a form or workspace. Contact support for account closure, billing questions, and requests for assistance.'],
      ['Additional terms for processing', 'Customers who require a processing agreement should request the current agreement and deployment details before sending regulated personal data.'],
    ],
    links: [['Acceptable use', '/acceptable-use'], ['Privacy policy', privacy], ['Contact us', contact]],
  },
  privacy: {
    title: 'Privacy policy',
    summary: 'How Forms4Web handles account information, form submissions, and service requests.',
    publication,
    sections: [
      ['Account information', 'Forms4Web uses Google to verify sign-in and associates your account email with your workspace. It stores your Google account identifier and email address, your account name, workspace names, membership, form settings, and plan information needed to provide the service. An essential session cookie keeps a signed-in browser associated with the account.'],
      ['Form submissions', 'Responses can contain text, email addresses, and files chosen by the form owner and the person submitting the form. The service stores them in the workspace inbox and delivers them to the recipients or integration destinations selected by the workspace.'],
      ['Submission source', 'A workspace’s server can include a visitor’s IP address, browser identifier, and page address when creating a submission. Forms4Web removes the query and fragment from a supplied page address before storage. Source information follows the submission’s retention policy and is available in the submission details, through authorized read API keys, and in submission emails sent to verified workspace recipients.'],
      ['Security and operations', 'The service uses verification, rate limits, domain rules, and optional CAPTCHA to manage access and abuse. Production deployments require HTTPS and a data encryption key. Workspace members with access can read and export stored submissions within the plan’s history window.'],
      ['Billing and integrations', 'A configured payment processor handles checkout and billing. Configured email delivery, CAPTCHA, and webhook services receive the data required for their role. Workspace owners should review a destination’s privacy terms before enabling it.'],
      ['Retention and deletion', 'Each submission uses the storage policy in effect when it is accepted. Form managers can also review and apply a saved policy to existing submissions. Expired entries and their attachments are deleted during cleanup. The workspace plan sets how far back members can view and export stored submissions. Copies in email, exports, and external integrations follow the receiving system’s policies.'],
      ['Support and abuse records', 'The service retains support, feedback, privacy, and abuse reports for up to one year. An operator can use these records to respond to the request, investigate misuse, or follow up about service operations.'],
      ['Optional public feedback', 'You can ask us to consider an idea for the Forms4Web on-site board. An approved summary may remain public after the private request expires. The board associates votes with the accounts that cast them and displays vote totals publicly.'],
      ['Hosted feedback and support', 'UserJot hosts the public feedback portal, roadmap, and optional workspace support widget. UserJot receives the content you choose to enter there. The workspace opens its widget with page context disabled and passes no Forms4Web account details to initialize it. Feedback sent through the private Forms4Web form follows the support record retention described above.'],
      ['Requests about your data', 'For a submission you sent to another organization, contact the organization that operates that form. For your Forms4Web account or a request addressed to the service, select Privacy request on the contact page.'],
    ],
    links: [['Send a privacy request', '/contact?type=privacy'], ['Data processing', '/dpa'], ['UserJot privacy information', 'https://userjot.com/privacy']],
  },
  'acceptable-use': {
    title: 'Acceptable use policy',
    summary: 'Rules for collecting responses and using the Forms4Web service.',
    publication,
    sections: [
      ['Collect responses with permission', 'Use Forms4Web for websites and forms you own or manage with authorization. Explain why a field is needed and ask only for information appropriate to the stated purpose.'],
      ['Respect people receiving messages', 'Use form notifications for requests submitted to that form. Keep recipient lists authorized, and configure automatic replies only for people who expect to receive them.'],
      ['Prohibited uses', 'Do not use the service for credential theft, impersonation, unsolicited bulk sending, harassment, distributing harmful files, or attempts to interfere with another site or workspace. Do not use forms to collect payment card details or authentication secrets.'],
      ['Keep your workspace secure', 'Remove access when it is no longer needed. Rotate keys if a form is abused, restrict allowed domains when practical, and monitor new integrations and destinations.'],
      ['Report abuse', 'Send the page URL and factual details about the activity, including its approximate time. Leave passwords, financial information, and unrelated personal records out of the report.'],
    ],
    links: [['Report abuse', abuse], ['Terms of service', '/terms']],
  },
  dpa: {
    title: 'Data processing',
    summary: 'Processing details for workspace owners and a way to request an agreement.',
    publication,
    sections: [
      ['Scope and roles', 'The workspace owner determines which fields its website collects and the purpose of that collection. Forms4Web processes those responses to validate, retain, deliver, export, and remove them according to the service settings. The authorization and roles for a particular deployment belong in the applicable processing agreement.'],
      ['Categories and duration', 'Responses may include visitor contact details, messages, and attachments that the workspace owner configures. Forms4Web stores form records according to their retention settings, subject to deletion and the conditions in the agreement. Access in the dashboard is limited to the workspace plan’s submission history window.'],
      ['Instructions and confidentiality', 'The agreement should set out the customer’s documented instructions, including directions expressed through form and workspace settings. It should limit access to personnel who need it to operate the service and who are subject to confidentiality obligations.'],
      ['Controls', 'Workspace membership, session authorization, encryption for configured production storage, origin restrictions, rate limits, and retention policies support the hosted service. A deployment-specific agreement should identify operational controls, backup and deletion practices, and security contacts.'],
      ['Providers and transfers', 'Processing locations and subprocessors depend on the configured hosting, email, payment, and optional delivery providers. The agreement should identify authorized subprocessors, how changes are communicated, and the mechanism used for any regulated international transfer.'],
      ['Incident notice and individual rights', 'The provider and workspace owner should establish a contact for suspected incidents and a process for retrieving, correcting, or deleting records when an individual makes a request. The agreement should describe notice, cooperation, and information needed to evaluate an incident and meet applicable obligations.'],
      ['Return, deletion, and verification', 'Before closing a workspace, its owner can export records that it needs to keep. The agreement should set the schedule for deleting data and backups, identify any legal retention exceptions, and describe how the owner can verify the deployment’s controls.'],
      ['Request an agreement', 'Include your organization name, workspace, intended use, and contact email. The service operator can confirm applicable terms, the provider list, and how to execute an agreement.'],
    ],
    links: [['Request a processing agreement', '/contact?type=privacy'], ['Privacy policy', privacy], ['GDPR processor requirements', 'https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/']],
  },
};
