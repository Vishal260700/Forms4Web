---
description: "Find common failures by checking the request, inbox, and delivery status."
---

# Troubleshoot a form

## Check the published page {#check-the-published-page}

Inspect the page where visitors submit. Confirm the action uses the expected Forms4Web origin, the method is POST, and the hidden access\_key matches the active form. For a key replacement, deploy the new markup before testing again.

## The request is rejected {#the-request-is-rejected}

Open the browser’s Network panel and read the response. A forbidden source usually means the publishing hostname or iframe origin is missing from Settings. A paused form returns a not-found response. A CAPTCHA error calls for a fresh widget token and matching provider keys.

* [Response status codes](api-reference.md#status-codes)

## The request succeeds but the inbox is empty {#the-request-succeeds-but-the-inbox-is-empty}

Check that you opened the correct form and workspace. Look for a real submission ID in a JSON response. A filled honeypot can appear to succeed without creating an inbox record, so verify that your botcheck field is hidden, clear, and excluded from autofill.

## The inbox has the entry but email is missing {#the-inbox-has-the-entry-but-email-is-missing}

Open the submission’s details and check Delivery status. It updates each destination while work is queued or retrying and shows the time of a scheduled retry. Confirm the selected verified recipient and look in the recipient’s spam or quarantine folder. A Local outbox result on a development server means Forms4Web recorded the message locally.

## Get help {#get-help}

When contacting support, include the affected form name, a public page URL if you can share it, the time of a recent test, and its status or error. Leave out visitor data, session tokens, provider secrets, and webhook URLs.

* [Service status](<https://bitebrake.com/status>)
* [Contact support](<https://bitebrake.com/contact>)
