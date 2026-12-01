# Forms4Web backend

Forms4Web stores submissions in SQLite or PostgreSQL and sends receipt email and integration events through a durable queue. It also serves the compiled frontend when available. Node.js 22.13 or later is required.

## Local development

Run `npm ci --prefix backend` and `npm run dev --prefix backend` from the repository root. The default server listens on `127.0.0.1:8787`. The frontend dev server proxies `/api` from `http://127.0.0.1:4173`.

With SMTP unset, sign-in returns a development-only email code and submissions are stored with captured email delivery status. The development mode can create an account without proving control of its email address. Use it only on a private machine with test data.

Run `npm test --prefix backend` to verify OTP and session enforcement, submission and CSV behavior, workspace isolation, paid features, configuration and persistence.

## Deployment

Build the frontend and use `npm run start --prefix backend`. Production startup checks that `FRONTEND_DIST` contains the app shell and the HTML and assets listed in the build manifests. Use `npm --prefix backend run verify:build` to check a fresh build before deploying. The container checks HTTP readiness at `/api/health`. Readiness requires a working database connection and, for SQLite, enough free space on its volume. Set `APP_ORIGIN` to the HTTPS address visitors use. Terminate TLS at a reverse proxy and set `TRUST_PROXY` to the actual trusted proxy hop count. Configure the proxy to replace forwarding headers from clients and accept multipart requests up to the 30 MB attachment allowance plus multipart overhead.

Set `NODE_ENV=production`, `AUTH_SECRET`, `DATA_ENCRYPTION_KEY`, `SMTP_HOST`, `SMTP_FROM`, and `SUPPORT_EMAIL`. Production validates these on startup. SMTP uses implicit TLS on port 465 and requires STARTTLS on other ports. Use a verified sending address and configure SPF, DKIM and DMARC for its domain. Privacy requests, abuse reports, feedback and other inquiries are recorded and forwarded to `SUPPORT_EMAIL` with their request IDs.

Set `SMTP_MESSAGE_MAX_BYTES` to your relay's encoded message limit. It defaults to 40,000,000 bytes for Amazon SES. If a submission notification with attachments would exceed that budget, the recipient gets the notification with a link to the authenticated workspace inbox, where the original files remain available.

Set `DPA_PDF_PATH` to your approved processing agreement PDF to make it available in Billing & usage. Use `DPA_DOWNLOAD_DATE_FIELD` with an approved template of up to 5 MB that has a visible AcroForm text field for the download date, such as `download_date`. The application fills that field with the UTC date in `YYYY-MM-DD` format and includes the date in the download filename. Signed, certified, and encrypted PDFs are served as supplied. If the file or configured date field is unavailable, Billing offers the processing overview and a link to request an agreement. Workspace owners can opt in to a monthly usage report under Preferences. The email queue also delivers the monthly submission limit alerts to owners.

AES-256-GCM protects form settings, submission content, stored file bytes, support messages, and queued payloads when the key is configured. Use encrypted storage for the database, logs, and backups. Store and back up the data key separately. Changing it requires re-encrypting stored records first. Monitor database capacity, growth, and backup health. `GLOBAL_ATTACHMENT_STORAGE_BYTES` defaults to 20 GB of stored upload payloads. Pro and Agency also have workspace caps of 5 GB and 10 GB. Budget for encoding and database recovery files in addition to nominal attachment size.

Use a clean database for a new production installation. Rotate compromised access keys from form settings and revoke compromised bearer tokens in workspace API settings. Configure the [Better Stack public status page](#better-stack-public-status) after the production origin is available.

The email and webhook queue retries transient failures. Receipts use stable message IDs. Webhook consumers can deduplicate using `X-Forms4Web-Event-ID`. The inbox keeps accepted entries even if delivery later fails. Attachments are untrusted user uploads, so apply your organization's malware scanning policy when handling them. Constrain outbound access at the host or network level as an additional control.

### SQLite deployment

Leave `DATABASE_URL` empty and run one application process with `RUNTIME_ROLE=all`, the default role. Mount a writable, persistent local volume for `DATA_PATH`. Use SQLite's online backup mechanism or stop writers before taking a backup, and test restoring it with the associated data key. `MIN_FREE_STORAGE_BYTES` reserves 1 GiB of local free space by default. Deletion releases attachment quota, and SQLite can reuse pages already allocated on disk.

### PostgreSQL and separate workers

Set `DATABASE_URL` to a dedicated PostgreSQL 15+ database. For an off-host database, use a private endpoint and verified TLS, for example `?sslmode=verify-full` with a trusted CA. The database account needs permission to create and migrate the application schema. Each process uses a pool of up to `DATABASE_POOL_SIZE` connections, which defaults to 10. Budget connections across replicas and monitor storage, WAL, and backups at the database host. Attachments are encrypted database records. [node-postgres TLS configuration](https://node-postgres.com/features/ssl)

`RUNTIME_ROLE=all` serves HTTP and runs background work in one process. For separate processes, use the same image and set `RUNTIME_ROLE` for each process.

- `api` serves the website and API and queues background jobs.
- `delivery` processes email, Google Sheets, and webhook jobs. By default, it serves all three lanes. Set `DELIVERY_LANES` to a comma-separated subset of `email,sheets,webhook` to split them across workers.
- `analytics` aggregates form activity.
- `cleanup` applies retention and account deletion rules, schedules usage notifications, and records the health observations read by `/api/status`.

Publish only the `api` container's HTTP port. Keep the database URL, auth secret, data key, and integration settings consistent across roles. Start with one Sheets delivery lane and one cleanup process. The included [Compose configuration](../compose.yaml) starts one of each role with a prebuilt application image. Use the database's network hostname in `DATABASE_URL` if it runs on a shared private Docker network.

```sh
docker compose up -d
docker compose exec api node src/ops-status.js
```

To serve the agreement with Compose, mount the PDF read-only in the `api` container. Use a host file that the container's `node` user can read. Save an override file such as `compose.dpa.yaml` with the following settings, supplying the real absolute host path.

```yaml
services:
  api:
    environment:
      DPA_PDF_PATH: /run/forms4web/processing-agreement.pdf
    volumes:
      - type: bind
        source: /absolute/path/to/approved-dpa.pdf
        target: /run/forms4web/processing-agreement.pdf
        read_only: true
        bind:
          create_host_path: false
```

Use `docker compose -f compose.yaml -f compose.dpa.yaml up -d` to include the override.

Run `npm --prefix backend run ops:status` with the deployment environment to inspect role progress, pending and terminal deliveries, analytics backlog, and overdue retention. The output excludes credentials and submission contents. Monitor these values alongside API errors and latency. Worker containers check their own recent progress without exposing an HTTP port.

### Pipelines

- Admission commits encrypted submissions, quota counters, receipt settlement, and durable delivery and analytics work together. PostgreSQL serializes admission within a workspace and lets separate workspaces admit independently.
- Delivery workers fence claims with a lease token, verify current routing and retention before sending, and retry with jitter. Delivery is at least once. Email uses stable message IDs, webhooks carry `X-Forms4Web-Event-ID`, and Google Sheets retries use fixed row positions.
- Analytics queues UTC dates, form IDs, and accepted or filtered outcomes. Workers commit rollups and queue removal together. Per-form analytics begins with newly ingested events. The workspace dashboard keeps its historical monthly and all-time counts.
- Inbox, API, exports, and attachments enforce expiry even when cleanup is behind. Physical cleanup runs in bounded batches and releases attachment quota. Whole-workspace account deletion still cascades atomically. Define database backup expiry alongside the online retention policy.

### Copy an existing SQLite deployment to PostgreSQL

Rehearse the copy with a SQLite backup and a disposable PostgreSQL database. For cutover, stop the application and its workers, back up the SQLite database, and provision an empty PostgreSQL destination. Use the current `DATA_ENCRYPTION_KEY` and keep the same `AUTH_SECRET`. Run the migration with `DATABASE_URL` set to the destination and the source path passed explicitly. The command needs enough local temporary disk space for a complete SQLite snapshot.

```sh
npm --prefix backend run db:migrate-sqlite -- /absolute/path/to/forms4web.sqlite
```

The command snapshots the SQLite source, copies application records, and commits after validating encrypted payload access, record counts, tenant relationships, attachment totals, and sequence positions. It refuses to overwrite existing application records. After a successful copy, start the application against PostgreSQL. Check `/api/health`, confirm workers in `ops:status`, and test sign-in, form submission, and delivery before restoring public traffic. Retain the original SQLite backup. After PostgreSQL accepts new writes, a rollback needs a plan to reconcile them before returning traffic to SQLite.

### Better Stack public status

Create monitors against the deployed HTTPS origin. To rehearse on staging, use separate monitors against a reachable staging origin and keep them off the public production status page. A cloud monitor cannot reach the localhost preview directly. For private staging, use an approved proxy accessible to Better Stack. [API monitor setup](https://betterstack.com/docs/uptime/api-monitor/) · [Private network monitoring](https://betterstack.com/docs/uptime/monitoring-private-networks/)

| Displayed component | Request | Monitor setting |
| --- | --- | --- |
| Public website | `GET /` | Keyword `name="forms4web-surface" content="website"` |
| Dashboard | `GET /app/login` | Keyword `name="forms4web-surface" content="dashboard"` |
| API readiness | `GET /api/health` | HTTP uptime check. A ready deployment returns `200` and `{"ok":true}`. |
| Session boundary, optional | `GET /api/me` without cookies or authentication | Exact HTTP status `401`, if the plan supports expected-status monitors. |

The checks use read-only routes. They cover page routing, readiness, and the anonymous session boundary. Publish a component only for the behavior its monitor verifies. [Keyword monitors](https://betterstack.com/docs/uptime/keyword-monitor/) · [Expected status codes](https://betterstack.com/docs/uptime/api/create-a-new-monitor/)

For separate submission components, configure monitors that verify the rejection contract as well as the status code. The public JSON and URL-encoded `POST /api/submit` requests can use the invalid `forms4web-monitor` key and check for `404` and `This form could not be found or is paused.` in the respective response format. An anonymous JSON `POST /api/v1/submissions` with `{}` returns `401` and `WWW-Authenticate: Bearer realm="Forms4Web"`. These requests create no form entries. Better Stack's expected-status checks cover individual status codes. Its Playwright monitors can also check the response body, headers, and type. [Expected status codes](https://betterstack.com/docs/uptime/api/create-a-new-monitor/) · [Playwright monitors](https://betterstack.com/docs/uptime/playwright-monitor/)

Create the Forms4Web status page as unpublished and add the production monitors under **Structure → Displayed components**. Use the history widget and a 90-day window. Leave unmonitored days out of the uptime calculation. Publish after the production monitors have checked their targets. Use status reports for service incidents and maintenance reports for scheduled work. [Status page setup](https://betterstack.com/docs/uptime/getting-started-with-status-pages/) · [History settings](https://betterstack.com/docs/uptime/api/create-a-new-status-page/) · [Incident updates](https://betterstack.com/docs/uptime/creating-status-report-and-status-update/) · [Maintenance reports](https://betterstack.com/docs/uptime/api/create-a-new-status-page-report/)

Before publishing, confirm the production origin, the Better Stack organization and alert recipients, and the public status page URL. Use the Better Stack address or point an owned status subdomain at `statuspage.betteruptime.com` with a CNAME. After verifying the published page over HTTPS, set `VITE_FORMS4WEB_BETTER_STACK_URL` to that URL for the frontend build. [Custom domain setup](https://betterstack.com/docs/uptime/custom-subdomain/)

## Stripe

Set the Stripe secret key, signing secret, and four recurring price IDs in the sample environment file to enable Checkout and the billing portal. Set `STRIPE_PORTAL_CONFIGURATION_ID` to a Forms4Web-only Stripe portal when the account serves other products. Register an HTTPS webhook at `/api/billing/webhook` for `checkout.session.completed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.pending_update_applied`, `customer.subscription.pending_update_expired`, and `invoice.paid`. Deploy a signing secret for that endpoint and keep the key, prices, and portal in the same Stripe mode. Test checkout, a pending upgrade invoice, and cancellation in Stripe test mode before enabling live payments. [Stripe API keys](https://docs.stripe.com/keys)

Starter is application-based. To accept payment for an approved applicant, configure the optional `STRIPE_STARTER_YEAR_PRICE_ID` and have the verified applicant identify their own workspace. On the application host, run `npm run billing:starter-checkout --prefix backend -- <workspace-uuid>`. The command binds Stripe to that workspace's verified owner and prints the payment URL. Share the URL privately with the approved owner. Keep Starter out of self-service plan switching in the Stripe portal to preserve approval.

For optional email branding removal, configure both `STRIPE_WHITE_LABEL_MONTH_PRICE_ID` and `STRIPE_WHITE_LABEL_YEAR_PRICE_ID` with separate recurring prices. Match each add-on price’s currency and interval to the corresponding Pro and Agency prices. Preserve those IDs across deployments for existing subscribers.

To sell extra capacity on Pro and Agency, configure the monthly and annual price pairs in `.env.example` for team seats, linked-address packs of 25, and attachment storage packs of 10 GB. Match the prices to the base plan interval and currency. Provision attachment storage before offering storage packs. Lower limits apply to new invitations, linked addresses, and uploads.

The upgrade dialog reads configured fixed recurring prices from Stripe. The checkout request includes the displayed subtotal and currency, which Forms4Web checks against current prices before creating a session. Every price in the selection must use the same default currency. Stripe displays the final amount with any applicable taxes and discounts. [Stripe pricing](https://docs.stripe.com/products-prices/manage-prices)

Owners can include configured add-ons in Checkout and update add-ons under **Billing & usage → Add-ons** on an active Pro or Agency subscription with fixed prices in the subscription’s currency, matching monthly or annual billing intervals, automatic collection, and a saved card or Link payment method. Forms4Web previews prorations and asks the owner to confirm before Stripe attempts payment. A charge that requires payment leaves entitlements on the prior selection until Stripe applies the update and a verified webhook refreshes them. The owner can use the hosted invoice to complete payment. Use the billing portal or support for other subscription states. [Stripe pending updates](https://docs.stripe.com/billing/subscriptions/pending-updates) · [Stripe customer portal limitations](https://docs.stripe.com/customer-management#limitations)

Owners of eligible Pro subscriptions can review a same-cycle Agency upgrade from Billing & usage. `GET /api/billing/plan-changes` reports availability or an existing pending upgrade. `POST /api/billing/plan-changes/review` estimates proration, retained add-ons, and recurring cost in the subscription currency’s minor units. The signed estimate expires within five minutes or at the end of the current billing period, whichever comes first. `POST /api/billing/plan-changes/apply` accepts the signed `quote` once the owner confirms. Pass the active workspace ID as `workspace` on all three requests to catch a workspace switch. Stripe can request payment through a hosted invoice. Forms4Web activates Agency after a verified Stripe snapshot confirms the change and payment. Use the portal or UserJot support for other plan changes. [Stripe invoice previews](https://docs.stripe.com/api/invoices/create_preview) · [Stripe pending updates](https://docs.stripe.com/billing/subscriptions/pending-updates)

## Google sign-in setup

Create a Google Cloud web application OAuth client for Forms4Web and configure the consent screen for your intended users. Register the exact deployment `APP_ORIGIN` followed by `/api/auth/google/callback` as an authorized redirect URI. Set `GOOGLE_SIGN_IN_CLIENT_ID` and `GOOGLE_SIGN_IN_CLIENT_SECRET` on the backend. Keep the sign-in client separate from the Google Sheets integration. [Google OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect)

Google sign-in requires a verified Gmail or Google Workspace account. Existing users should use their Forms4Web account address. Verify production sign-in, then set `GOOGLE_SIGN_IN_ONLY=1` to make Google the sole login method. Set `GOOGLE_SIGN_IN_ONLY=0` to restore password and email-code sign-in during recovery.

## Google Sheets setup

Enable the Google Sheets API in the deployment’s Google Cloud project. Set `GOOGLE_SHEETS_CLIENT_ID` and `GOOGLE_SHEETS_CLIENT_SECRET` for a web OAuth client, and register the exact value of `APP_ORIGIN` followed by `/api/google-sheets/callback` as its redirect URI. Configure the Google consent screen for your audience and use a dedicated OAuth client for this connector. See the [Google web server flow](https://developers.google.com/identity/protocols/oauth2/web-server).

The connector uses the `drive.file` scope and can create a spreadsheet in the Google account approved by the workspace owner or a form editor. `DATA_ENCRYPTION_KEY` is required. To let them pick an existing spreadsheet, enable Google Picker API in the OAuth client’s Cloud project. Set `GOOGLE_SHEETS_PICKER_APP_ID` to the numeric project number and `GOOGLE_SHEETS_PICKER_KEY` to a browser key restricted to Picker API and your app origin. Pick an editable spreadsheet to create a response tab or use a compatible existing tab. [Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes) · [Google Picker setup](https://developers.google.com/workspace/drive/picker/guides/web-picker)

For a populated tab, use unique plain-text headings in row 1 with no gaps or extra spaces, and keep all existing data under those headings. Oversized or incompatible tabs need another destination. Forms4Web matches field names to headings exactly, adds new columns on the right, and reserves new rows after the last occupied row. A delivery fails when it detects an incompatible header edit or another entry in its reserved row.

For new connections, each submitted field gets a stable column and each entry gets a fixed row. Values are written literally. Existing connections keep their original layout. Keep the managed tab in its original order and use another tab for sorting and reporting. Google Drive controls access to the copied rows. The Forms4Web inbox retains the original files and messages according to workspace settings.

Check the flow in your Google Cloud test audience before enabling the connector for production users. Verify that Google creates the sheet under the correct account and that a test form submission arrives in its original row. A workspace owner or form editor can disconnect locally. The Google account holder can revoke the application’s access, which can affect all forms connected to that account.

## Managed hCaptcha setup

To offer **Managed hCaptcha**, set `HCAPTCHA_SITE_KEY` and `HCAPTCHA_SECRET` on each API runtime. Use a production site key configured for the sites that will use it. The form setup examples include the public site key, and only the server uses the verification secret. Forms configured with their own credentials use the keys saved in their settings.

If you replace the managed site key, customers using it need to publish a fresh form example. Keep managed credentials configured until those forms have switched to their own keys or another provider. [hCaptcha verification setup](https://docs.hcaptcha.com/#verify-the-user-response-server-side)

## Managed Telegram bot setup

Create a dedicated Forms4Web bot through BotFather. Set `TELEGRAM_BOT_USERNAME` without the leading `@`, `TELEGRAM_BOT_TOKEN`, and an independently generated `TELEGRAM_WEBHOOK_SECRET` of 32 to 256 letters, digits, underscores, or hyphens. Supply these values to the API and webhook delivery workers through server environment secrets. Enable group joins in BotFather if group destinations are offered.

Use Telegram's `setWebhook` method with the exact deployment `APP_ORIGIN` followed by `/api/telegram/webhook`, the configured secret as `secret_token`, and `allowed_updates` set to `["message"]`. Check the webhook status with `getWebhookInfo` and verify a sample submission to a private chat and a group before enabling it for users. [Telegram webhook registration](https://core.telegram.org/bots/api#setwebhook) · [Telegram bot links](https://core.telegram.org/bots/features#deep-linking)

The Telegram card issues a ten-minute link to the selected form's manager. They start the bot in Telegram and confirm the verified chat in Forms4Web. The link and confirmation can each be used once. Forms can also connect to a customer-owned bot using its sendMessage endpoint and chat ID.

## Feedback board moderation

The feedback form is private by default. If a sender allows the idea to be considered for the public board, its request ID appears in `npm --prefix backend run feedback:board -- pending`. The support inbox receives the request and its consent status. Review the request before drafting public copy, and exclude names, emails, website URLs, and private details.

Create a separate JSON file with a `title`, `summary`, and optional `status`, such as `planned`. Publish on the server with `npm --prefix backend run feedback:board -- publish REQUEST_ID /absolute/path/to/public-copy.json`. Only opted-in requests can be published. The command copies the reviewed title, summary, and status to the board. It leaves the original request in the private support store.

List approved ideas with `npm --prefix backend run feedback:board -- ideas`. Use `status IDEA_ID open|planned|in_progress|shipped` to update progress. Use `hide IDEA_ID` or `restore IDEA_ID` to change visibility while preserving votes. Public visitors can read approved ideas at `/feedback/board`. A signed-in user can add or remove one vote per idea.

## Abuse report review

Operators with database access can review abuse reports on the application host. Use the same environment and database as the app. In the application container, run `node src/abuse-review.js` with the corresponding arguments.

```sh
npm --prefix backend run abuse:review -- list pending
npm --prefix backend run abuse:review -- show REPORT_ID
npm --prefix backend run abuse:review -- status REPORT_ID in_review
npm --prefix backend run abuse:review -- status REPORT_ID resolved
```

The queue lists receipt IDs, review status, and dates in pages of 50. Pass an offset after the status to read more, or use `all` to include dismissed and resolved cases. `show` includes the reporter’s submission, so use it in a private terminal. Reports begin as `pending`. Review statuses record the decision and the cases expire with the original support requests.

## API

- Submit with `POST /api/submit` and an `access_key` body field or use `POST /api/submit/:accessKey`. Send JSON, URL-encoded fields or multipart form data. The separation between access keys and private read tokens lets public sites embed the submission key.
- Send `Idempotency-Key` on the public submission endpoint when a client might retry. Reuse the key with the same submission fields, attachments, and Reply-To for up to 24 hours, subject to retention. Concurrent retries return `409` with `Retry-After`. Reusing a key for different submission content returns `409`.
- With a JSON request or `Accept: application/json`, a successful response includes `success`, `message` and `submissionId`. Errors include `success: false` and `error`. Standard HTML posts receive a result page or a 303 redirect to the URL set by the form owner. A populated `botcheck` honeypot is accepted without creating a record.
- The same-origin account app uses an HTTP-only session cookie. Pro and Agency owners can invite teammates as viewers or form editors, and can update access later. Viewers can review and export submissions. Editors can create and organize forms, configure delivery, and moderate submissions. Owners handle billing, team access, scoped API tokens, form deletion, and access-key rotation. Existing members and pending invitations keep view-only access until an owner grants editing. A downgrade to a plan without team seats pauses granted editing access. An allowlist can contain up to 100 exact browser hostnames per form. An origin header alone does not verify a non-browser client.
- In a form’s notification settings, an owner can verify an inbox with a one-time email code. Workspace members are already verified. To and CC share the recipient limit of 1 on Free, 3 on Starter, 5 on Pro, and 10 on Agency. The verified address pool per workspace is 2, 5, 10, or 20 respectively. Unlinking or removing access prevents future delivery to that address. The sender display name keeps the SMTP service address. Subject, name, and introduction can include a field such as `{{name}}` or the form name as `{{form.name}}`.
- Set `notificationLayout` to `plain`, `summary`, or `letter` in form settings. The styled layouts include a plain-text version. Email branding removal changes the inbox link label for submission notifications. The link still requires workspace access, and the message uses the deployment’s verified sender address.
- Pro and Agency owners can select `custom` and set `notificationHtml` in form settings. Use up to 12,000 characters of headings, paragraphs, lists, tables, emphasis, or fixed absolute HTTPS links. The service removes scripts, styles, images, embeds, and unsupported attributes. Field placeholders such as `{{message}}` and `{{form.name}}` work in text and are escaped before delivery. The introduction and protected inbox link remain in the HTML, and a plain-text version contains the submission fields. After a downgrade, delivery uses plain text and the saved template is available after upgrading.
- Starter, Pro, and Agency support 1, 5, and 10 integrations per form. Generic webhooks include `X-Forms4Web-Signature: t=TIMESTAMP,v1=HEX`. The digest is HMAC-SHA256 using the form's secret and the exact timestamp, a period and the raw request body. Slack, Discord and Telegram receive provider-shaped messages. On downgrade, delivery stays within the new limit, with Google Sheets first and other destinations in setup order.
- Notion uses the webhook delivery lane and requires `DATA_ENCRYPTION_KEY`. Users supply a Notion internal connection token and a data source ID in the form's Integrations tab. Grant Read content and Insert content capabilities and add the connection to the source database in Notion. The provider receives plain-text page content. The worker honors `Retry-After` on rate limits and records other provider failures in the inbox. A worker crash after Notion accepts a page can cause a duplicate on lease recovery. The submission ID is included in the page body. [Notion internal connections](https://developers.notion.com/guides/connections-and-tokens/internal-connections)
- Starter, Pro, and Agency support additional CAPTCHA providers. Pro and Agency also permit file attachments and CAPTCHA-gated email autoresponders.
- Pro and Agency workspace owners can create revocable API keys scoped to one form or the workspace. Send the key in the `Authorization: Bearer TOKEN` header to read `/api/v1/forms`, `/api/v1/forms/:id`, `/api/v1/forms/:id/submissions`, or `/api/v1/forms/:id/submissions/:submissionId`. The submission list accepts inclusive RFC 3339 `from` and `to` values and `limit` and `offset` pagination.
- `GET /api/status` reports service checks for this deployment and historical observations collected while it was running.
