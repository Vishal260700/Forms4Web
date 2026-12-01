---
description: "Deliver events to webhooks, Slack, Discord, Telegram, or Google Sheets."
---

# Connect a destination

## Configure a webhook {#configure-a-webhook}

Open Integrations on the form and add a public HTTPS endpoint using the default port. A form can connect 1 destination on Starter, 5 on Pro, and 10 on Agency, including Google Sheets. Choose JSON for a receiver you maintain. Return a 2xx status when the receiver accepts an event. Failed or timed-out deliveries can be retried.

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

Turn off Send new submissions to pause delivery while keeping the spreadsheet connected. Turn it on to send new submissions to the same tab. Submissions received while delivery is paused stay available in the form inbox.

Field names match existing headings exactly. New columns go on the right, and submissions are written as literal values in rows reserved after the existing data. Keep the managed tab in its original order and use a separate tab for sorting or reporting. Detected heading changes or occupied reserved rows cause the affected delivery to fail.

Use Change spreadsheet to send future submissions to a different spreadsheet or tab. Choose your current tab to refresh Google authorization and keep its column mapping and queued deliveries. After disconnecting, you can select the same tab again from the original form. New rows start after existing data and any rows already reserved for that tab.

If Google authorization expires, start it again from the form’s Google Sheets settings. If you’ve signed out, sign in and open the intended form’s Integrations to restart setup.

* [Google Sheets guide](<https://bitebrake.com/integrations/google-sheets>)

## Build a workflow {#build-a-workflow}

For Notion, Airtable, or another service, point the JSON webhook at a workflow engine or server you control. Map only the fields the destination needs and store its credentials in the workflow.

* [Browse integrations](<https://bitebrake.com/integrations>)
