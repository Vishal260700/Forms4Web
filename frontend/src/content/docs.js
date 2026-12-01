const section = (title, paragraphs, extra) => ({
  title,
  paragraphs: typeof paragraphs === 'string' ? [paragraphs] : paragraphs,
  ...extra,
});

const doc = (slug, title, summary, sections) => ({ slug, title, summary, sections });

const links = (...items) => ({ links: items });
const code = (language, snippet) => ({ language, code: snippet });
const table = (headers, rows) => ({ table: { headers, rows } });

const htmlForm = `<form method="post" action="__FORMS4WEB_ORIGIN__/api/submit">
  <input type="hidden" name="access_key" value="YOUR_FORM_KEY">
  <label for="contact-email">Email</label>
  <input id="contact-email" type="email" name="email" autocomplete="email" required>
  <label for="contact-message">Message</label>
  <textarea id="contact-message" name="message" rows="5" required></textarea>
  <input name="botcheck" type="text" hidden tabindex="-1" autocomplete="off">
  <button type="submit">Send message</button>
</form>`;

const ajaxForm = `${htmlForm.replace('<form ', '<form id="contact-form" ')}
<p id="form-status" role="status"></p>
<script type="module">
  const form = document.querySelector('#contact-form');
  const status = document.querySelector('#form-status');
  const submitButton = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submitButton.disabled = true;
    status.textContent = 'Sending…';
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new FormData(form),
      });
      const result = await response.json();
      status.textContent = result.error ?? result.message;
      if (response.ok && result.success) form.reset();
    } catch {
      status.textContent = 'A connection error occurred. Check your connection and try again.';
    } finally {
      submitButton.disabled = false;
    }
  });
</script>`;

const gettingStarted = [
  doc('installation', 'Quickstart', 'Create an endpoint, install your form, and check its first submission.', [
    section('Create a form', 'Sign in to Forms4Web and choose New form. Enter a name and the website where you’ll use it, then choose verified recipients. Use localhost for local testing. Copy the public access key from Setup after creating the form.', links(['Open form setup', '/app/new'])),
    section('Connect the markup', 'Paste this into the part of your page where visitors can contact you. Replace YOUR_FORM_KEY with the key shown in the workspace. Keep a name on each field that should appear in the inbox.', code('HTML', htmlForm)),
    section('Set only the form action', 'If your site builder only accepts a form action, choose Form action URL in Form setup. Copy the per-form URL into your builder’s action setting and use the POST method. The URL includes your public access key, so you can skip the hidden access_key field. The installation examples update to use that URL.'),
    section('Send a test', 'Submit a sample from the published page. Open Inbox for that form, check the fields and the delivery state, and verify you can respond to the address shown. Tests that reach the inbox count toward the workspace’s monthly allowance.'),
    section('Choose the production domains', 'Once the form works, open Settings and add the hostnames allowed to submit. Include the published domain and any preview domains you regularly test from. Retest once the list is in place.', links(['Form customization', '/docs/customizations'], ['Troubleshooting', '/docs/troubleshooting'])),
    section('Pause or remove a form', 'In Settings, open Advanced options, turn on Disable form submissions, and save. Pausing rejects new submissions and keeps the existing inbox and settings. To permanently remove the form, a workspace owner can open Danger zone and confirm with the current form name.'),
  ]),
  doc('customizations', 'Customize a form', 'Choose fields, delivery settings, and what visitors see after submitting.', [
    section('Fields and validation', 'Give each control a descriptive label and a stable name such as project_type or order_reference. Browser validation can catch empty required fields and malformed email addresses before a request. Keep any privacy notice and choice about optional fields in your own form.'),
    section('Email destination and reply address', [
      'In Settings, choose the verified addresses that receive submission notifications. A valid replyto field takes precedence over an email field for the Reply-To address. A subject from the form settings takes precedence over a submitted subject, followed by the form name. The sender display name from Settings takes precedence over a submitted from_name.',
      'Workspace owners can verify recipient addresses with Manage linked emails while creating a form or editing its email settings. The form stays open while you verify. You can also manage addresses in Account → Linked emails. A pending verification reserves a linked email slot. Your sign-in email and teammate addresses are available through workspace membership. Your plan sets a separate recipient limit for each form.',
    ]),
    section('Choose an email layout', [
      'Choose Plain text, Summary card, or Letter in the form’s email notification settings. Styled notifications include a plain-text version. You can keep your recipient routing, introductory message, and sender display name with any layout.',
      'Pro and Agency can choose Custom HTML, use inline styles for color, typography, and spacing, and add a logo from a fixed HTTPS image URL. In the template text, use a placeholder such as {field:message} to insert a submitted value. Open Preview email to check the layout with sample data. The preview marks the logo position without loading the hosted image.',
      'Preview email shows the current draft’s To, Cc, and Bcc recipients and the Reply-to address from the sample data. Sample fields lists up to ten merge fields used in the draft. Edit the values and select Update preview to check the result. In Advanced options, use Preview email changes to check draft introductions and see the subject reference added when email grouping is off. Previewing leaves your settings unsaved and sends no message.',
      'Open Change template in Email configuration to browse built-in layouts and their previews. Choose Use template and save your email configuration. All plans can preview the full gallery. Pro and Agency can use the Modern, Elegant, Compact, Bold, Dark, and Custom HTML layouts.',
    ]),
    section('Choose an email introduction', 'On a paid plan, open Settings → Advanced options → Email introduction to use standard text, write a custom introduction, or hide it. Choosing standard text or hiding the introduction keeps your saved custom text available for later.'),
    section('Success page', [
      'Set an After-submit redirect in Settings → Email configuration to send successful native form submissions to a page you own. Leave it blank to use the Forms4Web confirmation page.',
      'For separate confirmation pages, turn on Allow a redirect from the HTML form and add a hidden redirect field to each page. Use a full HTTPS URL with the same origin as the page that submits the form. Forms4Web uses the saved fallback if the field is unavailable or the URL fails that check. Set a fixed after-submit redirect in the dashboard if your confirmation page uses a different origin.',
      'An inline Fetch integration receives a JSON result and can choose its own navigation or message.',
    ], code('HTML', '<input type="hidden" name="redirect" value="https://example.com/support/thanks">')),
    section('Set a retention window', [
      'New forms store submissions for three years by default. To change the period, open Settings → Advanced options → Submission storage retention. Choose 7 days, 30 days, 3 months, 1 year, 3 years, or Match plan history. Pro and Agency can keep submissions indefinitely.',
      'Saving a new policy applies it to future submissions and opens a review for existing entries. The review counts submissions and attachments that would expire immediately. Use Review stored submissions to return to this step later. Cleanup permanently deletes expired submissions and their attachments. Open any visible entry to see its storage deadline or how long it remains visible in Spam.',
      'The plan’s history window determines how far back you can view and export stored entries. When a workspace with indefinite retention moves to a plan that lacks that option, new entries are stored for the plan’s history period until you change the setting or upgrade.',
    ]),
    section('Add hCaptcha on any plan', [
      'Open the form’s Settings and choose Managed hCaptcha when available. Save the setting and copy the updated code from Form setup to add the challenge to your site.',
      'To use your own keys, create a site key for your website in hCaptcha. Choose hCaptcha in form settings and save the public site key and secret. The generated example embeds the public site key. Forms4Web verifies the challenge before storing the submission.',
    ], links(['hCaptcha setup', 'https://docs.hcaptcha.com/'])),
    section('Pause and replace a key', 'Pause the form in Settings to stop new submissions while keeping the existing records. When you replace its key, update every deployed copy because the previous key stops accepting submissions immediately.', links(['All form options', '/docs/options-reference'])),
  ]),
  doc('pro-features', 'Paid features', 'Send attachments, verify CAPTCHA tokens, add follow-up email, and route form events.', [
    section('Attachment uploads', [
      'Use multipart/form-data and a named file field. Pro allows two files per submission, up to 5 MB each and 5 GB per workspace. Agency allows three files, up to 10 MB each and 10 GB per workspace. Signed-in members can preview supported images, PDFs, and text files from the form inbox or File Manager, and download any available attachment.',
      'For a multi-file picker, open your form’s Setup and copy the Drag & drop example. It includes your plan’s file limits and your configured CAPTCHA. Visitors can choose files from their device, drop them, and remove individual files before sending. The example accepts PDF, PNG, and JPEG. Update the file input’s accept attribute and its hint to suit your form.',
      'If the files would make the email too large to send, use the link in the notification to download them from the inbox.',
    ], links(['File upload example', '/examples/file-upload-form'], ['Drag-and-drop example', '/examples/javascript-file-upload-form'], ['Compare plans', '/pricing'])),
    section('Add drag and drop to an existing form', [
      'Add data-forms4web-upload to a named file input and load the upload script once. Keep method="post" and enctype="multipart/form-data" on the form. The file stays in the browser until the visitor submits.',
      'Use required for a mandatory attachment, multiple for a multi-file selection, and accept to limit the file picker. Set data-forms4web-max-files and data-forms4web-max-file-bytes to client-side limits that fit your plan. The server also checks the combined uploads across all file inputs.',
      'To customize the drop hint, add data-forms4web-drop-label. The regular file picker works without JavaScript.',
    ], code('HTML', `<label>Attachments
  <input type="file" name="attachment" data-forms4web-upload multiple accept="image/*,.pdf"
    data-forms4web-max-files="2" data-forms4web-max-file-bytes="5000000">
</label>
<script src="__FORMS4WEB_ORIGIN__/client/upload.js" defer></script>`)),
    section('CAPTCHA', 'Starter, Pro, and Agency can also use Cloudflare Turnstile or Google reCAPTCHA v2 or v3. Register your published hostnames with your provider. Save its secret in form Settings and copy the matching Setup example. The site key can appear in your website’s markup.', {
      ...code('HTML', `<!-- Load the script once on your page. -->
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<!-- Put this element inside your form. -->
<div class="cf-turnstile" data-sitekey="YOUR_PUBLIC_SITE_KEY"></div>`),
      ...links(['Try the reCAPTCHA v2 example', '/examples/recaptcha-contact-form'], ['Embed a Turnstile widget', 'https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/'], ['Display reCAPTCHA v2', 'https://developers.google.com/recaptcha/docs/display'], ['Set up reCAPTCHA v3', 'https://developers.google.com/recaptcha/docs/v3']),
    }),
    section('Use reCAPTCHA v3 with your own code', [
      'Request a fresh token for each submit attempt with grecaptcha.execute using the action forms4web_submit. Send it in g-recaptcha-response immediately. Forms4Web requires that action and a verification score of at least 0.5. The installed HTML and JavaScript examples already request a fresh token.',
      'If your existing embed sends recaptcha_response with the contact action, select Google reCAPTCHA v3 and enable Accept older reCAPTCHA v3 embeds in Security settings. The legacy token must meet the same score and hostname checks. When both fields are present, Forms4Web verifies g-recaptcha-response.',
    ]),
    section('Autoresponders', [
      'On Pro or Agency, save a short plain-text response in Settings after enabling CAPTCHA. A valid submitted email and configured outgoing email are required. Send a test from the published form and review the response before you share the form.',
      'Add placeholders such as {field:first_name} to the subject or reply message. In Preview reply, open Sample fields to test the placeholders with example values. The preview uses the sample data only for rendering.',
    ]),
    section('Remove branding from notification emails', 'Pro and Agency workspace owners can enable email branding removal where available. Submission notifications still include a secure workspace link and use the service’s verified sending address.'),
    section('Manage subscription add-ons', [
      'Pro includes three teammate seats and Agency includes ten. The workspace owner has a separate seat. Workspace owners can add teammate seats, linked inboxes, attachment storage, or email branding removal when those add-ons are available. Add-ons selected at checkout show their recurring prices in Stripe.',
      'Choose add-ons from Upgrade your plan when starting a subscription. Switch between monthly and yearly pricing, then review your selections and their quoted recurring cost before opening Stripe.',
      'To manage an eligible existing subscription, open Billing & usage and choose Add-ons. Review the updated recurring price and any estimated adjustment before confirming. If Stripe requests payment, use the invoice link and refresh the status after paying. Your existing limits stay in place until Stripe applies the change.',
      'Use the billing portal to update payment details, or contact support if the change is unavailable.',
    ], links(['Open billing', '/app/billing'])),
    section('Check your subscription', [
      'Workspace owners can open Billing & usage to see payment status and scheduled cancellation. Choose Refresh billing after returning from Stripe to reload subscription status and invoices. The workspace plan updates when Forms4Web receives confirmation from Stripe.',
      'Eligible Pro workspaces with add-ons can select Review Agency upgrade to keep their current billing cycle and add-ons. Check the estimated charge or credit before confirming. If Stripe requests payment, use Resume Agency upgrade to find the invoice and check the status. Contact support for other plan changes that the portal cannot make.',
    ], links(['Open billing', '/app/billing'])),
    section('Workspace members and automation', 'Pro and Agency workspace owners can invite teammates. Open the invitation link with the email address that received it, then select Open workspace. On Starter, Pro, and Agency, connect a webhook to deliver submissions to an endpoint you manage.', links(['Webhook setup', '/docs/integrations'], ['Open team settings', '/app/account/team'])),
  ]),
  doc('examples', 'Form examples', 'Try a working pattern, then copy and adapt its source.', [
    section('Begin with HTML', 'Use the standard form if a full-page confirmation works for your visitors. The raw example has the smallest set of fields. The grid example keeps the same request format and changes the layout.', links(['Basic contact form', '/examples/basic-html-contact-form'], ['Responsive two-column form', '/examples/multi-column-contact-form'], ['Unstyled form', '/examples/raw-contact-form'])),
    section('Keep the visitor on the page', 'Use the Fetch example if the page should retain its scroll position. Announce pending, successful, and failed requests in a status region. Clear the fields only after the service receives the submission.', links(['Inline JavaScript example', '/examples/ajax-contact-form'], ['Validation example', '/examples/javascript-form-validation'])),
    section('Collect different kinds of input', 'Try a feedback panel, a short survey, or a file upload. The previews run in the browser. To send a real submission from your website, use the copyable source with a key from your workspace.', links(['Feedback panel', '/examples/popover-feedback-widget'], ['Multi-step survey', '/examples/multistep-survey-form'], ['Attachment example', '/examples/file-upload-form'], ['All examples', '/examples'])),
  ]),
  doc('integrations', 'Connect a destination', 'Send submissions to webhooks, Slack, Discord, Telegram, Google Sheets, or Notion.', [
    section('Configure a webhook', [
      'Open Integrations on the form and add a public HTTPS endpoint using the default port. A form can connect 1 destination on Starter, 5 on Pro, and 10 on Agency. Choose JSON for a receiver you maintain. Return a 2xx status when the receiver accepts an event. Failed or timed-out deliveries can be retried.',
      'Choose Event details under Payload format for the default JSON with fields inside fields. Choose Form fields to send the field names at the top level, for example when mapping fields in Zapier, Make, or n8n. The flat body uses submittedAt for the submission timestamp and reserves forms4webTest for test deliveries. Submitted values with those names remain available in the inbox and in the Event details format.',
      'Use Send test on a saved active JSON webhook to check the connection. Forms4Web sends one signed sample in the selected format. An Event details test uses the webhook.test event, and a Form fields test has forms4webTest set to true. Check for the marker before running live automations. The test result shows the endpoint’s HTTP status when it responds and reports timeouts separately. The test uses no submission allowance.',
      'Named JSON destinations support up to 10 request headers, including Authorization. Header values are encrypted with the destination and used for test and submission deliveries. The saved configuration shows header names. Replace a value by entering it again. If you change the webhook URL, enter any header values you want sent to the new endpoint.',
    ]),
    section('Check the inbound signature', [
      'Both payload formats include the X-Forms4Web-Event-ID header with the submission or test ID. Use it as an idempotency key.',
      'X-Forms4Web-Signature has the format t=<Unix seconds>,v1=<hex digest>. Compute the HMAC-SHA256 of the exact timestamp, a period, and the raw request body using the form’s webhook signing secret as the key. Compare the received and computed digests in constant time. Reject stale timestamps and store processed event IDs.',
    ], code('JSON', `{
  "event": "submission.created",
  "id": "submission-id",
  "form": { "id": "form-id", "name": "Contact" },
  "fields": { "email": "visitor@example.com", "message": "Hello" },
  "createdAt": "2026-01-01T12:00:00.000Z"
}`)),
    section('Map top-level form fields', 'Form fields sends the same submission with the submitted field names in the top-level JSON object. The submittedAt property is the timestamp.', code('JSON', `{
  "email": "visitor@example.com",
  "message": "Hello",
  "submittedAt": "2026-01-01T12:00:00.000Z"
}`)),
    section('Connect a supported delivery format', [
      'Choose Slack or Discord and save the incoming webhook URL issued for your channel. In Telegram, start the Forms4Web bot in your chosen chat and confirm the connection in the dashboard when the managed bot is available. Use Change chat to verify a new chat for the same destination. Future submissions use the new chat when delivery is enabled. You can also use your own bot’s sendMessage URL and chat ID. Check who has access to the destination before forwarding submissions. Pause a destination to stop new deliveries while keeping its settings. Resume it to send future entries.',
      'Use Send test to post one sample notification to a saved, active destination. The dashboard reports the result and the provider’s HTTP status when it responds. The sample contains no submission data and uses no submission allowance.',
    ], links(['Slack setup guide', '/integrations/slack'], ['Discord setup guide', '/integrations/discord'], ['Telegram setup guide', '/integrations/telegram'])),
    section('Connect Google Sheets', [
      'Open the Integrations tab of a paid form and set up Google Sheets. Create a spreadsheet or use Google Picker to choose an editable file and select or create a tab. An existing tab can be blank or have unique plain-text headings in row 1 without gaps or extra spaces. Keep all existing data under those headings. If Forms4Web cannot check the data safely, choose a smaller tab or create a new one.',
      'When delivery is active, choose Send test in Google Sheets settings to add a sample row to the connected tab. Look for a submission ID starting with forms4web-test. The test uses synthetic data.',
      'Turn off Send new submissions to pause delivery while keeping the spreadsheet connected. Turn it on to send new submissions to the same tab. Submissions received while delivery is paused stay available in the form inbox.',
      'Field names match existing headings exactly. New columns go on the right, and submissions are written as literal values in rows reserved after the existing data. Keep the managed tab in its original order and use a separate tab for sorting or reporting. Detected heading changes or occupied reserved rows cause the affected delivery to fail.',
      'Use Change spreadsheet to send future submissions to a different spreadsheet or tab. Choose your current tab to refresh Google authorization and keep its column mapping and queued deliveries. After disconnecting, you can select the same tab again from the original form. New rows start after existing data and any rows already reserved for that tab.',
      'If Google authorization expires, start it again from the form’s Google Sheets settings. If you’ve signed out, sign in and open the intended form’s Integrations to restart setup.',
    ], links(['Google Sheets guide', '/integrations/google-sheets'])),
    section('Connect Notion', [
      'Create an internal Notion connection with Read content and Insert content capabilities. Add it as a connection on the original database. In the database’s settings, open Manage data sources and choose Copy data source ID.',
      'In the form’s Integrations tab, choose Notion and enter the connection token and data source ID. Use Send test to create a page titled Forms4Web test. To rotate a token, edit the destination and enter the new token. Leave the token field blank to keep the saved credential.',
      'Each new submission creates a database page. The title uses the form name, and the page body contains the timestamp, submission ID, and form fields. Long responses may be shortened in Notion. The full response and any attached files remain in the form inbox.',
      'Forms4Web retries explicit rate limits for submission delivery. If a request times out or returns an ambiguous error, check the Notion database for the submission ID before manually creating a replacement page.',
    ], links(['Notion setup guide', '/integrations/notion'])),
    section('Connect Airtable', [
      'Create a single line text field for the submission ID and a plain long text field for the response JSON. Give an Airtable personal access token access to the base with the schema.bases:read and data.records:write scopes.',
      'In the form’s Integrations tab, choose Airtable. Enter the token, base ID, table ID, and the names or IDs of the required columns. Optionally map form fields to additional text columns. Use Send test to check write access and see a sample record.',
      'Forms4Web uses the submission ID to update the same record on retry. A response that exceeds Airtable’s 100,000-character text limit stays in the inbox and shows a failed delivery. File attachments stay in Forms4Web. Edit the destination to rotate the token or pause delivery without disconnecting it.',
    ], links(['Airtable setup guide', '/integrations/airtable'])),
    section('Build a workflow', 'For other services, point the JSON webhook at a workflow engine or server you control. Map only the fields the destination needs and store its credentials in the workflow.', links(['Browse integrations', '/integrations'])),
  ]),
];

const references = [
  doc('options-reference', 'Options reference', 'See which request fields are stored and which control how a submission is handled.', [
    section('Request fields', 'Use stable names between 1 and 100 characters. Custom fields appear in your inbox and their values can be text, numbers, booleans, or lists of these types.', table(['Field', 'What it does'], [
      ['access_key', 'The public key for /api/submit. The key in /api/submit/{key} takes precedence when using that path.'],
      ['apikey', 'Legacy public key field. Used when the URL key and access_key are absent. Excluded from stored fields and deliveries.'],
      ['email', 'Stored as a form field. A valid value can set Reply-To and receive a configured autoresponder.'],
      ['subject', 'Stored with the submission. A plain-text value can set the notification’s subject.'],
      ['from_name', 'Stored with the submission. A plain-text value can set the notification’s sender display name when Settings leaves it blank.'],
      ['replyto', 'Overrides the email used for Reply-To when valid. The value is not stored as a form field.'],
      ['ccemail', 'Requests additional notification copies when a paid form enables Allow CC from website submissions. Separate addresses with semicolons.'],
      ['redirect', 'Requests an absolute HTTPS confirmation URL for a native HTML submission when that form enables redirects. The URL must share the submitting page’s origin.'],
      ['botcheck', 'Leave this hidden field empty. A filled honeypot triggers the spam filter. Eligible entries appear in the Spam folder.'],
      ['cf-turnstile-response', 'Turnstile widget token. Required when the form uses Turnstile.'],
      ['h-captcha-response', 'hCaptcha widget token. Required when the form uses hCaptcha.'],
      ['g-recaptcha-response', 'Provider token for a form that uses reCAPTCHA v2 or v3. For v3 use the forms4web_submit action.'],
      ['recaptcha_response', 'Legacy reCAPTCHA v3 token for the contact action. Requires Accept older reCAPTCHA v3 embeds in Security settings and is used when g-recaptcha-response is absent.'],
    ])),
    section('Server-owned controls', [
      'Configure the default redirect and webhook destinations in the dashboard. Forms can opt in to same-origin submission redirects. The redirect and webhook fields are excluded from stored submission fields. Properties named __proto__, constructor, and prototype are also reserved.',
      'With Allow CC from website submissions enabled in Email configuration, the form adds eligible ccemail addresses after saved recipients. Forms4Web checks workspace verification and the plan limit and ignores unavailable or malformed addresses. The field is excluded from stored submission fields and CSV exports. Retrying an accepted submission with the same idempotency key reuses the original delivery.',
    ], code('HTML', '<input type="hidden" name="ccemail" value="team@example.com; accounts@example.com">')),
    section('Files and repeat values', 'Use a multipart request for named file inputs and repeat the field name to send several values with a standard form. Use arrays for repeated values in JSON. Avoid naming different questions identically unless they intentionally have the same key.', links(['API reference', '/docs/api-reference'], ['Customization', '/docs/customizations'])),
  ]),
  doc('api-reference', 'Form Submission API', 'Post fields with a public access key and read the response format your integration needs.', [
    section('Endpoint and request formats', [
      'POST to /api/submit with access_key in the request body, or POST to /api/submit/{key}. Send JSON, URL-encoded form data, or multipart form data. Multipart is required for files. A custom Content-Type header is unnecessary when Fetch sends a FormData body.',
      'Older HTML forms can use the hidden apikey field with a Forms4Web public access key. Forms4Web uses the URL key first, then access_key, then apikey. It excludes apikey and recaptcha_response from stored fields and deliveries. The paid features guide describes both reCAPTCHA v3 token formats.',
    ], code('Shell', `curl '__FORMS4WEB_ORIGIN__/api/submit' \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json' \\
  --data '{"access_key":"YOUR_FORM_KEY","email":"sample@example.com","message":"Example message"}'`)),
    section('Success and errors', 'An accepted JSON request returns a success flag, message, and submission ID. Flagged spam can receive a success response with a null ID. An accepted native form navigation requesting HTML returns a 303 redirect. It uses an eligible submitted redirect, then the form’s configured success URL, then the built-in confirmation page at /api/submit/success. Refreshing the built-in confirmation page makes a read-only GET request. JSON failures expose an error field.', code('JSON', `{
  "success": true,
  "message": "Your message was received.",
  "submissionId": "submission-id"
}`)),
    section('Retry without duplicating a submission', [
      'When submitting with Fetch or another HTTP client, send an Idempotency-Key header on the public endpoint. Generate one key per intended submission and reuse it if you retry the same request after a timeout. Keys can contain 1–128 letters, digits, periods, underscores, tildes, or hyphens.',
      'A completed request can be replayed for up to 24 hours, subject to retention. The same key and submission content return the previous result without creating a new inbox entry or sending another notification. A replay can return a null submission ID if the original entry was flagged as spam or has since been removed.',
      'If the first request is still running, the response is 409 with a Retry-After header. Wait that many seconds before retrying with the same key. Reusing a key for different fields, attachments, or Reply-To also returns 409. Use a new key for a new submission.',
    ]),
    section('Status codes', 'Use the HTTP status together with the response body to decide what to show. Preserve the visitor’s input when a request fails.', table(['Status', 'Common cause'], [
      ['200 / 303', 'Accepted JSON response, or redirected after an accepted native form post.'],
      ['400', 'Missing key, missing fields, invalid values, or an incomplete CAPTCHA.'],
      ['403', 'The source hostname is outside the allowed domain list.'],
      ['404', 'The form key is unknown or the form is paused.'],
      ['409', 'Form settings changed, a retry is still in progress, or the same idempotency key was used for different submission content.'],
      ['413', 'The request exceeds a text or attachment limit.'],
      ['429', 'The workspace quota or a request rate limit has been reached.'],
      ['503', 'Upload processing or CAPTCHA verification is temporarily unavailable.'],
    ])),
    section('Request and origin constraints', 'The service accepts up to 100 text field names and 25 values per name. Individual values can be up to 20,000 characters, with a combined limit of 128,000 bytes for stored text fields. If a form has an allowlist, make the request from a listed site with a usable Origin or Referer header.', links(['Options reference', '/docs/options-reference'], ['Troubleshooting', '/docs/troubleshooting'])),
  ]),
  doc('submissions-api', 'Submissions API and CSV export', 'Read and create form submissions with scoped server credentials, or download retained records as CSV.', [
    section('Create an API key', [
      'Pro and Agency workspace owners can create keys under the Workspace’s API keys settings. To create a key from a signed-in session, send a POST request to /api/workspace/api-keys with a name, an optional formId, and optional scopes. Copy the token when it is created and store it with your server secrets.',
      'Choose forms:read to discover form IDs and submissions:read to retrieve records. Add submissions:write when the server needs to create entries and trigger the form’s delivery. Limit a key to one form when possible. Each workspace can issue keys up to a limit of 10 active keys. Revoke a key in API keys or with DELETE /api/workspace/api-keys/{keyId}. Revocation takes effect immediately and appears under Revoked keys.',
    ], { ...code('JSON', `{
  "name": "Weekly inbox report",
  "formId": "YOUR_FORM_ID",
  "scopes": ["submissions:read"]
}`), ...links(['Open API key settings', '/app/api-keys']) }),
    section('Call the read API', [
      'Send the read token as a Bearer credential with requests from your server. Form responses include metadata and omit the form access key, recipient address, and private settings.',
      'Use either /api/v1 or /v1 as the base path. Both paths share API keys and form permissions. Failures under /v1 return an error object with code and message fields.',
      'Reads under /v1 allow 1,000 requests per key each UTC hour. Authenticated reads and writes at that path share a service-wide limit of 20 requests per second, with bursts of up to 50. Requests under /api/v1 allow 120 per key each minute. Writes on both paths also use the form’s submission limits. If a response includes Retry-After, wait for that many seconds before retrying.',
    ], code('Shell', `curl '__FORMS4WEB_ORIGIN__/api/v1/submissions?form_id=YOUR_FORM_ID&limit=25' \\
  -H "Authorization: Bearer $FORMS4WEB_READ_TOKEN"`)),
    section('Endpoints and query options', [
      'Use GET /api/v1/submissions with form_id to list retained inbox submissions from newest to oldest. Choose a limit from 1 to 100. The default is 50. Each response has data, has_more, and next_cursor. Pass next_cursor as cursor with the same key, form, and date filters. A final page has has_more set to false and next_cursor set to null.',
      'The list accepts inclusive RFC 3339 timestamps in from and to. Read one entry at GET /api/v1/submissions/{submissionId}. Its data object includes id, form_id, submitted_at, fields, and attachment metadata. When supplied by the submitting server, ip_address, user_agent, and site_url also appear on the submission. The nested form-submission routes return these values in a metadata object.',
      'Use GET /api/v1/forms to discover form IDs. Each item in data has form_id, form_name, created_at, and total_count for retained inbox entries. The response also includes forms with camelCase metadata. The form and nested form-submission lists support pagination with limit and offset. The nested submission list accepts the same date filters.',
    ], {
      ...table(['GET path', 'Required scope'], [
        ['/api/v1/forms', 'forms:read'],
        ['/api/v1/forms/{formId}', 'forms:read'],
        ['/api/v1/submissions?form_id={formId}', 'submissions:read'],
        ['/api/v1/submissions/{submissionId}', 'submissions:read'],
        ['/api/v1/submissions/{submissionId}/attachments/{fileId}', 'submissions:read'],
        ['/api/v1/forms/{formId}/submissions', 'submissions:read'],
        ['/api/v1/forms/{formId}/submissions/{submissionId}', 'submissions:read'],
      ]),
      ...links(['Submit from a browser', '/docs/api-reference']),
    }),
    section('Download files from your server', 'Each attachment in the submission list or detail response includes downloadUrl. Resolve it against your Forms4Web origin and send your Bearer token with the submissions:read scope. The response contains the file bytes and a download filename in Content-Disposition. Downloads follow the key’s workspace and form access and are available while the submission is retained in the inbox.', code('Shell', `curl --fail '__FORMS4WEB_ORIGIN__/api/v1/submissions/SUBMISSION_ID/attachments/FILE_ID' \\
  -H "Authorization: Bearer $FORMS4WEB_READ_TOKEN" \\
  --output attachment.bin`)),
    section('Create submissions from your server', [
      'Send JSON to POST /api/v1/submissions with a Bearer key that has submissions:write. Set form_id to a form the key can access and place the submitted values in fields. A 201 response includes submissionId and a data object with id, form_id, and submitted_at. Resolve the Location response header against your Forms4Web origin to read the stored record with a key that has submissions:read. A retained submission returns the original timestamp and location when retried with the same idempotency key and content.',
      'Set subject, from_name, preheader, or replyto at the top level to customize this notification’s subject, sender display name, inbox preview, or Reply-To address. The service still sends from its verified address. Use cc and bcc to add one address in each field alongside the configured recipients. Each copy must be a verified workspace address or member, and the plan’s recipient limit applies. Delivery checks those recipients again before sending.',
      'These options apply only to this notification. Form fields, saved settings, autoresponses, and other integration deliveries follow the original request and form configuration. For a retry with Idempotency-Key, send the same fields, notification options, and visitor metadata.',
      'For a regular write key, include the originating address in metadata.site_url when the form restricts allowed domains. If the form requires CAPTCHA, send the visitor’s provider challenge token in captcha_token. All write keys are subject to rate limits, the workspace’s submission quota, and the form’s spam rules. A flagged request can return 202 with a null submissionId.',
      'To record the visitor’s source, include any of metadata.ip, metadata.user_agent, and metadata.site_url. Supply an IPv4 or IPv6 address, up to 512 characters of user-agent text, and an HTTP or HTTPS URL of up to 2,000 characters. Forms4Web rejects URLs with credentials and removes any query and fragment before storage. The source is retained with the submission and appears in its details, read API responses, and workspace submission emails sent to verified recipients. Send an IP address or user agent explicitly to record it.',
      'For attachments, include an attachments array with filename, standard padded base64 content, and optional content_type for each file. The API accepts up to 10 files and 5 MB of decoded attachment data per request. Workspace and service storage quotas apply. Submission notification emails include a link for each stored file. Follow the link to open the file in File Manager, then sign in or open the form’s workspace if prompted. The download is available while the file is retained.',
    ], code('Shell', `curl '__FORMS4WEB_ORIGIN__/api/v1/submissions' \\
  -H "Authorization: Bearer $FORMS4WEB_WRITE_TOKEN" \\
  -H 'Content-Type: application/json' \\
  --data '{"form_id":"YOUR_FORM_ID","fields":{"message":"A new enquiry"},"subject":"Enquiry from our server","metadata":{"ip":"203.0.113.42","site_url":"https://example.com/contact"}}'`)),
    section('Connect a server that submits directly', [
      'For a system that sends entries directly from a private server, select one form when creating the key. Enable Create submissions and Server-only submissions. An API request to create the key uses that form’s ID and the scopes submissions:write and submissions:server.',
      'Requests using this key skip browser CAPTCHA and allowed-site checks for the selected form. For requests arriving at your server from visitors, verify those requests before sending them to Forms4Web. Store this key only on your server or in your secret manager. Use the public submission endpoint and access key for forms that submit from a browser.',
    ]),
    section('Read from a signed-in session', 'The dashboard uses a workspace session. GET /api/forms/{formId}/submissions lists stored records within the plan’s history window, newest first. Use sort=oldest for the reverse order, days to limit the time window, and delivery to filter by delivery status. The default limit is 50 and offset is 0. Set limit to an integer from 1 through 200, and offset to the number of records to skip. The JSON result provides submissions, total, folderTotal, limit, and offset.', code('JavaScript', `const path = \`/api/forms/\${encodeURIComponent(formId)}/submissions?limit=50&offset=0\`;
const response = await fetch(path, { credentials: 'same-origin' });
if (!response.ok) throw new Error('Could not load the inbox');
const { submissions, total } = await response.json();`)),
    section('Search a submission folder', [
      'Choose a column heading to sort the current page. Choose it again to reverse the order. Use Clear page sort to return to the folder’s date order.',
      'Resize a column by dragging its right edge or focusing the resize handle and using the Left and Right Arrow keys. Use Columns → Reset columns to restore the default layout.',
      'Choose Find in table or press Cmd+F or Ctrl+F while the table has focus to highlight matching cells on the current page. Use Enter to move forward, Shift+Enter to move back, and Escape to close find.',
      'Use Search submissions to find matching field values across every page of the selected Inbox or Spam folder. Choose a field under Search in to limit results to that field. From a signed-in session, send POST /api/forms/{formId}/submissions/search with q and optional field, folder, sort, days, delivery, limit, and offset in the JSON body. Pass the exact field name when specifying field. Search ignores letter case, applies the folder’s history window, and returns a total for the matching submissions.',
    ]),
    section('Read one entry or download an attachment', 'With a signed-in session, GET /api/forms/{formId}/submissions/{submissionId} returns an entry within its folder’s history window. Attachment entries give a file ID, name, content type, and size. Download a file at /api/forms/{formId}/submissions/{submissionId}/attachments/{fileId} using the same session.'),
    section('Spot new spam', 'The Spam badge counts entries still available in the folder. A dot marks activity since you last opened Spam. Opening the folder clears the dot for your account and keeps the total visible.'),
    section('Manage selected submissions', 'Use the checkboxes to select submissions on the current page. With form editing access, choose Move to Spam, Restore to Inbox, or Delete selected. Permanent deletion also removes the selected submissions’ attachments. If any selected submission is no longer available in the folder, refresh the page and select again.'),
    section('CSV export', [
      'Choose Export selected to download the checked rows in table order. Select Export in Inbox or Spam to pick columns. Use table columns copies the visible columns and their order. When a search, filter, or oldest-first order is active, choose Matching submissions to export across all pages in that date order, or choose the full folder.',
      'Download full CSV includes the entire available folder with identifiers, timestamps, delivery states, and the original fields as JSON. For a full export through a signed-in session, open /api/forms/{formId}/submissions.csv and use folder=spam for the spam folder.',
    ], links(['Open the workspace', '/app'])),
  ]),
  doc('troubleshooting', 'Troubleshoot a form', 'Find common failures by checking the request, inbox, and delivery status.', [
    section('Check the published page', 'Inspect the page where visitors submit. Confirm the action uses the expected Forms4Web origin, the method is POST, and the hidden access_key matches the active form. For a key replacement, deploy the new markup before testing again.'),
    section('The request is rejected', 'Open the browser’s Network panel and read the response. A forbidden source usually means the publishing hostname or iframe origin is missing from Settings. A paused form returns a not-found response. A CAPTCHA error calls for a fresh widget token and matching provider keys.', links(['Response status codes', '/docs/api-reference#status-codes'])),
    section('The request succeeds but the inbox is empty', 'Check that you opened the correct form and workspace. Look for a real submission ID in a JSON response. A filled honeypot can appear to succeed without creating an inbox record, so verify that your botcheck field is hidden, clear, and excluded from autofill.'),
    section('The inbox has the entry but email is missing', 'Open the submission’s details and check Delivery status. It updates each destination while work is queued or retrying and shows the time of a scheduled retry. Confirm the selected verified recipient and look in the recipient’s spam or quarantine folder. A Local outbox result on a development server means Forms4Web recorded the message locally.'),
    section('Get help', 'When contacting support, include the affected form name, a public page URL if you can share it, the time of a recent test, and its status or error. Leave out visitor data, session tokens, provider secrets, and webhook URLs.', links(['Service status', '/status'], ['Contact support', '/contact'])),
  ]),
  doc('faq', 'Questions and answers', 'Find short answers about form keys, email, limits, and hosting.', [
    section('Can a site run without a server?', 'Yes. A browser can post directly from a static page with normal HTML. Your site host only needs to serve the page and any assets it uses.'),
    section('What is a public form key?', 'It routes an incoming request to its form. Put it in the website form, and keep unrelated credentials such as dashboard session, CAPTCHA secrets, and webhook signing keys out of the markup.'),
    section('What if I hit my monthly limit?', 'The API returns 429 when the allowance is exhausted. The count is shared by forms in the same workspace and resets at the next UTC calendar month. Compare plans if you need more capacity.', links(['Plan comparison', '/pricing'])),
    section('Can I specify a custom page after sending?', 'Yes. Set the success URL in Settings for native browser posts. If your JavaScript handles the request, use its response to update the page or follow a URL your code controls.'),
    section('How long are responses kept?', [
      'Each form can store future submissions for up to 3 years. Pro and Agency also offer indefinite storage. A workspace owner can delete a submission from the inbox.',
      'In the inbox, you can view and export stored submissions from the last 30 days on Free, 90 days on Starter, or 365 days on Pro and Agency. Export the records you need before the entries expire or age out of your plan’s history window.',
    ]),
  ]),
];

const guides = [
  doc('html-and-javascript', 'HTML and JavaScript', 'Use a browser-native POST or progressively enhance it with an inline status.', [
    section('Start with a native form', 'Use the quickstart form first. Native submission requires no client script and takes the visitor to a confirmation page when the endpoint accepts their input.', links(['HTML starter', '/docs/installation#connect-the-markup'])),
    section('Add Fetch for inline feedback', 'Keep the action and method in the markup. Add a submit listener to post the current fields, prevent duplicate clicks while sending, and show the resulting state in a visible status element.', code('HTML and JavaScript', ajaxForm)),
    section('Verify browser policy', 'If your page sets a Content Security Policy, add the Forms4Web origin to form-action for native submission, and to connect-src for Fetch. Test the deployed page on a keyboard and a narrow screen.', links(['JavaScript platform guide', '/platforms/javascript-contact-form'])),
  ]),
  doc('js-frameworks', 'JavaScript frameworks', 'Connect forms built in React, Next.js, Vue, Nuxt, Svelte, and other client frameworks.', [
    section('Keep the form semantics', 'Wrap controls in a form, associate a label with every field, and handle the submit event instead of the button click. Native markup works for static and hydrated pages. A controlled form can add local state for pending, server error, and success.', links(['React', '/platforms/react-contact-form'], ['Vue', '/platforms/vue-contact-form'], ['Svelte', '/platforms/svelte-contact-form'])),
    section('Choose where to send', 'A directly submitted browser form is the simpler path for static exports. An existing framework server can validate or enrich fields before forwarding them. A server-side request has no browser origin, so review form domain settings and use a dedicated form if needed.', links(['Next.js', '/platforms/nextjs-contact-form'], ['Nuxt', '/platforms/nuxt-contact-form'], ['Next.js Server Action', '/blog/nextjs-server-actions-contact-form'])),
    section('Keep framework data private', 'Use the public form key in browser code. Keep webhook credentials, CAPTCHA secrets, and any credentials for downstream tools in server-side settings.'),
  ]),
  doc('site-builders', 'Site builders', 'Connect a custom HTML form in Webflow, Framer, or another visual site editor.', [
    section('Insert an embed', 'Use an HTML embed where the builder supports one. Add the native form markup and keep it outside any form wrapper that the builder already created. If the builder strips scripts, choose a native HTML submission.', links(['Webflow', '/platforms/webflow-contact-form'], ['Framer', '/platforms/framer-contact-form'])),
    section('Check the published page', 'Publish to the hostname where visitors will use the form. Test there because the editor and the live page can use different permissions and origins. For an iframe, run the test inside the actual iframe and check whether the builder permits form submissions.'),
    section('Test the visitor journey', 'Check labels, keyboard access, error messages, and success navigation on mobile and desktop. If you use an embed sandbox, verify that the confirmation URL opens where you expect.', links(['Landing page builders', '/docs/landing-page-builders'])),
  ]),
  doc('static-site-generators', 'Static site generators', 'Ship a working form from a generated page or shared template.', [
    section('Put the markup in a template', 'Create a reusable component, include, or partial in the language your site generator uses. Raw markup inside Markdown may be stripped by your build pipeline. Put the form directly in a template if it disappears from the final output.', links(['Astro', '/platforms/astro-contact-form'], ['Hugo', '/platforms/hugo-contact-form'], ['Jekyll', '/platforms/jekyll-contact-form'], ['Eleventy', '/platforms/eleventy-contact-form'], ['Gatsby', '/platforms/gatsby-contact-form'])),
    section('Inspect the build', 'Check the generated HTML for the action, fields, and public key. If the generator changes IDs or duplicates a component, give each rendered copy independent labels and IDs.'),
    section('Publish and test', 'Deploy the output to your static host and submit from the published URL. Use the published hostname in form settings when an allowlist is enabled.', links(['Hosting providers', '/docs/hosting'])),
  ]),
  doc('hosting', 'Hosting providers', 'Deploy your website wherever you like and send its form to Forms4Web.', [
    section('Keep two independent URLs', 'The website URL is where visitors see the form. Its action is the absolute Forms4Web endpoint URL. The services can use different hosts and domains. Check that both use HTTPS in production.'),
    section('Check host defaults', 'Some hosts can capture form submissions themselves. When moving a form to Forms4Web, remove any host-specific interception settings for that form and check the final rendered action after deployment.', links(['Vercel', '/platforms/vercel-contact-form'], ['Netlify', '/platforms/netlify-contact-form'], ['Cloudflare', '/platforms/cloudflare-contact-form'])),
    section('Test preview and production', 'Add any preview and production hostnames that you intend to use if your form restricts origins. A preview you no longer use can be removed from the allowed list without redeploying the site.'),
  ]),
  doc('jam-stack', 'Jamstack sites', 'Add a form submission endpoint while keeping your site’s pages static.', [
    section('Submit directly from the browser', 'Use a native form or a small Fetch handler in your front end. There is no need to redeploy your site when you update the verified recipient or pause a form in Forms4Web.', links(['Jamstack walkthrough', '/blog/working-contact-forms-jamstack-websites-api'], ['Static HTML walkthrough', '/blog/working-contact-forms-static-websites'])),
    section('Add server logic only where you need it', 'If your site already uses a serverless handler, it can validate requests or add project metadata before forwarding a JSON submission. Preserve the differences between browser origin checks, hosting permissions, and your own authentication.'),
  ]),
  doc('landing-page-builders', 'Landing page builders', 'Collect leads or feedback from a published landing page.', [
    section('Start with the smallest useful form', 'Ask for the fields you need to handle an inquiry. Use descriptive labels and make the purpose of the form clear near the submit button. If you offer a marketing opt-in, use its own field so you can distinguish the choice in your inbox.', links(['Choose a template', '/templates'])),
    section('Install and test the live embed', 'Set the embed’s action and key, publish the page, and submit once using a sample address. If your builder supports a custom endpoint directly, verify which content type and field names it sends.'),
    section('Choose a confirmation', 'Send successful native submissions to a published thank-you page, or announce success near the form when using JavaScript. Check the confirmation route and layout on mobile.'),
  ]),
  doc('wordpress', 'WordPress', 'Add a Forms4Web contact form to a WordPress page or theme.', [
    section('Add native markup', 'In the block editor, use Custom HTML for the simplest version of the form. If your role or hosting setup removes form markup, ask a site administrator to add it through a supported theme or block.', links(['Use the form markup', '/docs/installation#connect-the-markup'], ['WordPress Custom HTML block', 'https://wordpress.org/documentation/article/custom-html/'])),
    section('Avoid duplicate submission handlers', 'When adding the form beside an existing plugin, make sure it is outside that plugin’s form and its action points to Forms4Web. An existing plugin can still handle other forms on the same page.'),
    section('Test after publishing', 'Check the published page, including any caching or optimization layer. Send a test and look for the submission in Forms4Web rather than your WordPress admin.'),
  ]),
];

export const docsGroups = [
  { title: 'Getting started', entries: gettingStarted },
  { title: 'Reference and support', entries: references },
  { title: 'Platform guides', entries: guides },
];

export const docsEntries = docsGroups.flatMap(group => group.entries);

export function sectionId(title) {
  return title.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
