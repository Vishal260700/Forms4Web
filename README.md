# Forms4Web

Forms4Web connects an existing website form to an inbox, email delivery, and optional integrations. The React frontend lives in `frontend/`. The Node API and workers live in `backend/` and store data in SQLite or PostgreSQL.

## Run locally

Use Node.js 22.13 or newer. Install both packages from the repository root.

```sh
npm --prefix backend ci
npm --prefix frontend ci
```

Start the backend and frontend in separate terminals.

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Open [Forms4Web](http://127.0.0.1:4173). Use a test address to request a sign-in code. When SMTP is absent, the local UI shows the development code and the inbox records accepted submissions without sending mail. `frontend` proxies `/api` to the backend on port `8787`.

## Checks and build

```sh
npm --prefix backend test
npm --prefix frontend run build
npm --prefix backend run verify:build
```

The frontend build generates HTML and metadata for public pages and a separate workspace shell. The verification command serves the build with an isolated production configuration and requests the public routes, workspace shell, and static assets. `VITE_FORMS4WEB_PUBLIC_ORIGIN` adds canonical links and the sitemap. Pass the same origin when running the verification command to check both. `VITE_FORMS4WEB_X_HANDLE` enables the social link for a verified Forms4Web account. Add customer quotes with publication permission to `frontend/src/content/public-brand.js` to enable the testimonial section.

The public feedback page and workspace support menu use the same Forms4Web UserJot project. The public page opens the hosted feedback and roadmap. The workspace opens the widget on demand with page context disabled and without sending Forms4Web account details. The public page also offers the Forms4Web private form, with optional consent for an edited summary on the on-site board. To switch projects, set both `VITE_FORMS4WEB_USERJOT_PROJECT_ID` and `VITE_FORMS4WEB_USERJOT_URL` in the frontend build or Docker build arguments. Use the hosted board’s bare HTTPS address and copy the project ID from the widget snippet in UserJot. [Forms4Web feedback](https://forms4web.userjot.com/feedback) · [UserJot widget setup](https://feedback.userjot.com/help/articles/widget-installation) · [SDK reference](https://feedback.userjot.com/help/articles/widget-sdk-reference)

Enable Conversations to accept widget support messages and publish Help Center content for Juno to use in replies. [Conversations](https://feedback.userjot.com/help/articles/turn-on-conversations) · [Juno](https://feedback.userjot.com/help/articles/meet-juno)

## Deploy

The [AWS Terraform stack and operating guide](infra/README.md) cover the hosted Forms4Web deployment, monthly cost, database setup, and releases.

Build with the public HTTPS origin and serve `frontend/dist` through the API. Put the API behind an HTTPS reverse proxy and match `APP_ORIGIN` to `VITE_FORMS4WEB_PUBLIC_ORIGIN`. Provision PostgreSQL 15 or newer and set `DATABASE_URL` and the required server and SMTP settings in `backend/.env.production`. [Backend configuration and cutover](backend/README.md)

The included container builds this layout.

```sh
docker build --build-arg VITE_FORMS4WEB_PUBLIC_ORIGIN=https://forms.example.com -t forms4web .
docker compose up -d
docker compose exec api node src/ops-status.js
```

Before launch, confirm the operator and privacy details in the policy drafts, verify email delivery and reply authentication, set live billing prices to match the public pricing, and exercise receipts and renewals with the configured Stripe account. Set a support inbox for contact, feedback, privacy, and abuse submissions. Add the legal operator and effective date as `publication` metadata on each approved entry in `frontend/src/content/policies.js`.

### Documentation and status

Docusaurus builds the overview and guides in `docs/` into static files. The production image serves them on `docs.bitebrake.com`. Edit guide content in `frontend/src/content/docs.js`, then regenerate the Markdown with the public origins. Run the local preview from the repository root. [Docusaurus deployment guide](https://docusaurus.io/docs/deployment)

```sh
VITE_FORMS4WEB_PUBLIC_ORIGIN=https://bitebrake.com \
  VITE_FORMS4WEB_APP_ORIGIN=https://app.bitebrake.com \
  VITE_FORMS4WEB_API_ORIGIN=https://api.bitebrake.com \
  node frontend/scripts/export-docs.mjs
npm --prefix docs ci
npm --prefix docs run start
```

Set `VITE_FORMS4WEB_DOCS_URL` to the HTTPS docs origin and `VITE_FORMS4WEB_BETTER_STACK_URL` to the status page when building the production image. The app serves built-in docs and status pages for local builds with empty values. [Better Stack operator setup](backend/README.md#better-stack-public-status)

### Independent availability monitor for local testing

Run the status service on a separate host with its own persistent volume so it can serve the status page and record checks during an application outage. Every five minutes it checks the main health endpoint, public homepage, dashboard sign-in page and session API, the JSON and standard HTML form endpoints, and the authenticated submission API. The public form probes use a deliberately invalid form key. The authenticated API probe checks that the endpoint requires a key, without creating a form entry. The monitor retains 90 UTC days. Overall uptime tracks whether the main health endpoint responded, and each measured service reports uptime from its own completed checks. A component failure can show as degraded overall while the health endpoint still responds.

Build the frontend first. For a local preview against the development server, run this command and open [Independent status](http://127.0.0.1:8789/).

```sh
STATUS_TARGET_ORIGIN=http://127.0.0.1:4173 npm --prefix backend run status
```

For deployment, run the same application image on the status host and put it behind HTTPS. Replace the example with your public Forms4Web origin.

```sh
docker run -d --name forms4web-status -p 127.0.0.1:8789:8789 \
  -e STATUS_HOST=0.0.0.0 -e STATUS_TARGET_ORIGIN=https://forms.example.com \
  -v forms4web-status-data:/app/backend/data forms4web node src/public-status.js
```

For a build using the built-in status page, `VITE_FORMS4WEB_STATUS_URL` links to the independent monitor’s HTTPS URL. The monitor also accepts `STATUS_PORT`, `STATUS_STATE_PATH`, and `STATUS_FRONTEND_DIST`.

The status host publishes an incident archive at `/incidents` and a planned maintenance calendar at `/maintenance`. Open incidents and current or upcoming windows appear on its homepage. These notices use operator-written updates. Measured uptime continues to reflect the monitor’s own checks.

Run the following commands on the status host with the monitor's `STATUS_TARGET_ORIGIN` and persistent `STATUS_STATE_PATH`. With Docker, run `docker exec forms4web-status node src/status-announcements.js …` so the command shares the monitor's environment and volume. Titles and messages are public immediately.

```sh
npm --prefix backend run status:announce -- incident "Submission timeouts" "We are investigating slower responses."
npm --prefix backend run status:announce -- update INCIDENT_ID monitoring "Response times have returned to normal."
npm --prefix backend run status:announce -- update INCIDENT_ID resolved "The incident is resolved."
npm --prefix backend run status:announce -- maintenance START_ISO END_ISO "Database maintenance" "Expect brief delays."
npm --prefix backend run status:announce -- list incident YYYY-MM
```

An incident starts in `investigating` and can move through `identified`, `monitoring`, and `resolved`. A maintenance window starts in `scheduled` and accepts `in_progress`, `completed`, or `canceled`. Use a time zone in maintenance start and end times. Use the same status again to add another update to the timeline.

The visual design draws on the local Relay frontend. Product copy, form examples, and the documentation are original to Forms4Web.
