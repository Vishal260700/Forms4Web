---
description: "Find short answers about form keys, email, limits, and hosting."
---

# Questions and answers

## Can a site run without a server? {#can-a-site-run-without-a-server}

Yes. A browser can post directly from a static page with normal HTML. Your site host only needs to serve the page and any assets it uses.

## What is a public form key? {#what-is-a-public-form-key}

It routes an incoming request to its form. Put it in the website form, and keep unrelated credentials such as dashboard session, CAPTCHA secrets, and webhook signing keys out of the markup.

## What if I hit my monthly limit? {#what-if-i-hit-my-monthly-limit}

The API returns 429 when the allowance is exhausted. The count is shared by forms in the same workspace and resets at the next UTC calendar month. Compare plans if you need more capacity.

* [Plan comparison](<https://bitebrake.com/pricing>)

## Can I specify a custom page after sending? {#can-i-specify-a-custom-page-after-sending}

Yes. Set the success URL in Settings for native browser posts. If your JavaScript handles the request, use its response to update the page or follow a URL your code controls.

## How long are responses kept? {#how-long-are-responses-kept}

Each form can store future submissions for up to 3 years. Pro and Agency also offer indefinite storage. A workspace owner can delete a submission from the inbox.

In the inbox, you can view and export stored submissions from the last 30 days on Free, 90 days on Starter, or 365 days on Pro and Agency. Export the records you need before the entries expire or age out of your plan’s history window.
