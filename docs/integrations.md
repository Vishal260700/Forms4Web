---
description: "Send submissions to webhooks, Slack, Discord, Telegram, Google Sheets, or Notion."
---

# Connect a destination

## Configure a webhook {#configure-a-webhook}

Open Integrations on the form and add a public HTTPS endpoint using the default port. A form can connect 1 destination on Starter, 5 on Pro, and 10 on Agency. Choose JSON for a receiver you maintain. Return a 2xx status when the receiver accepts an event. Failed or timed-out deliveries can be retried.

Choose Event details under Payload format for the default JSON with fields inside fields. Choose Form fields to send the field names at the top level, for example when mapping fields in Zapier, Make, or n8n. The flat body uses submittedAt for the submission timestamp and reserves forms4webTest for test deliveries. Submitted values with those names remain available in the inbox and in the Event details format.

Use Send test on a saved active JSON webhook to check the connection. Forms4Web sends one signed sample in the selected format. An Event details test uses the webhook.test event, and a Form fields test has forms4webTest set to true. Check for the marker before running live automations. The test result shows the endpoint’s HTTP status when it responds and reports timeouts separately. The test uses no submission allowance.

Named JSON destinations support up to 10 request headers, including Authorization. Header values are encrypted with the destination and used for test and submission deliveries. The saved configuration shows header names. Replace a value by entering it again. If you change the webhook URL, enter any header values you want sent to the new endpoint.

## Check the inbound signature {#check-the-inbound-signature}

Both payload formats include the X-Forms4Web-Event-ID header with the submission or test ID. Use it as an idempotency key.

X-Forms4Web-Signature has the format t=&lt;Unix seconds&gt;,v1=&lt;hex digest&gt;. Compute the HMAC-SHA256 of the exact timestamp, a period, and the raw request body using the form’s webhook signing secret as the key. Compare the received and computed digests in constant time. Reject stale timestamps and store processed event IDs.

```json
{
  "event": "submission.created",
  "id": "submission-id",
  "form": { "id": "form-id", "name": "Contact" },
  "fields": { "email": "visitor@example.com", "message": "Hello" },
  "createdAt": "2026-01-01T12:00:00.000Z"
}
```

## Map top-level form fields {#map-top-level-form-fields}

Form fields sends the same submission with the submitted field names in the top-level JSON object. The submittedAt property is the timestamp.

```json
{
  "email": "visitor@example.com",
  "message": "Hello",
  "submittedAt": "2026-01-01T12:00:00.000Z"
}
```

## Connect a supported delivery format {#connect-a-supported-delivery-format}

Choose Slack or Discord and save the incoming webhook URL issued for your channel. In Telegram, start the Forms4Web bot in your chosen chat and confirm the connection in the dashboard when the managed bot is available. Use Change chat to verify a new chat for the same destination. Future submissions use the new chat when delivery is enabled. You can also use your own bot’s sendMessage URL and chat ID. Check who has access to the destination before forwarding submissions. Pause a destination to stop new deliveries while keeping its settings. Resume it to send future entries.

Use Send test to post one sample notification to a saved, active destination. The dashboard reports the result and the provider’s HTTP status when it responds. The sample contains no submission data and uses no submission allowance.

* [Slack setup guide](<https://bitebrake.com/integrations/slack>)
* [Discord setup guide](<https://bitebrake.com/integrations/discord>)
* [Telegram setup guide](<https://bitebrake.com/integrations/telegram>)

## Connect Google Sheets {#connect-google-sheets}

Open the Integrations tab of a paid form and set up Google Sheets. Create a spreadsheet or use Google Picker to choose an editable file and select or create a tab. An existing tab can be blank or have unique plain-text headings in row 1 without gaps or extra spaces. Keep all existing data under those headings. If Forms4Web cannot check the data safely, choose a smaller tab or create a new one.

When delivery is active, choose Send test in Google Sheets settings to add a sample row to the connected tab. Look for a submission ID starting with forms4web-test. The test uses synthetic data.

Turn off Send new submissions to pause delivery while keeping the spreadsheet connected. Turn it on to send new submissions to the same tab. Submissions received while delivery is paused stay available in the form inbox.

Field names match existing headings exactly. New columns go on the right, and submissions are written as literal values in rows reserved after the existing data. Keep the managed tab in its original order and use a separate tab for sorting or reporting. Detected heading changes or occupied reserved rows cause the affected delivery to fail.

Use Change spreadsheet to send future submissions to a different spreadsheet or tab. Choose your current tab to refresh Google authorization and keep its column mapping and queued deliveries. After disconnecting, you can select the same tab again from the original form. New rows start after existing data and any rows already reserved for that tab.

If Google authorization expires, start it again from the form’s Google Sheets settings. If you’ve signed out, sign in and open the intended form’s Integrations to restart setup.

* [Google Sheets guide](<https://bitebrake.com/integrations/google-sheets>)

## Connect Notion {#connect-notion}

Create an internal Notion connection with Read content and Insert content capabilities. Add it as a connection on the original database. In the database’s settings, open Manage data sources and choose Copy data source ID.

In the form’s Integrations tab, choose Notion and enter the connection token and data source ID. Use Send test to create a page titled Forms4Web test. To rotate a token, edit the destination and enter the new token. Leave the token field blank to keep the saved credential.

Each new submission creates a database page. The title uses the form name, and the page body contains the timestamp, submission ID, and form fields. Long responses may be shortened in Notion. The full response and any attached files remain in the form inbox.

Forms4Web retries explicit rate limits for submission delivery. If a request times out or returns an ambiguous error, check the Notion database for the submission ID before manually creating a replacement page.

* [Notion setup guide](<https://bitebrake.com/integrations/notion>)

## Connect Airtable {#connect-airtable}

Create a single line text field for the submission ID and a plain long text field for the response JSON. Give an Airtable personal access token access to the base with the schema.bases:read and data.records:write scopes.

In the form’s Integrations tab, choose Airtable. Enter the token, base ID, table ID, and the names or IDs of the required columns. Optionally map form fields to additional text columns. Use Send test to check write access and see a sample record.

Forms4Web uses the submission ID to update the same record on retry. A response that exceeds Airtable’s 100,000-character text limit stays in the inbox and shows a failed delivery. File attachments stay in Forms4Web. Edit the destination to rotate the token or pause delivery without disconnecting it.

* [Airtable setup guide](<https://bitebrake.com/integrations/airtable>)

## Build a workflow {#build-a-workflow}

For other services, point the JSON webhook at a workflow engine or server you control. Map only the fields the destination needs and store its credentials in the workflow.

* [Browse integrations](<https://bitebrake.com/integrations>)
