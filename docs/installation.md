---
description: "Create an endpoint, install your form, and check its first submission."
---

# Quickstart

## Create a form {#create-a-form}

Sign in to Forms4Web and choose New form. Enter a name and the website where you’ll use it, then choose verified recipients. Use localhost for local testing. Copy the public access key from Setup after creating the form.

* [Open form setup](<https://app.bitebrake.com/app/new>)

## Connect the markup {#connect-the-markup}

Paste this into the part of your page where visitors can contact you. Replace YOUR\_FORM\_KEY with the key shown in the workspace. Keep a name on each field that should appear in the inbox.

```html
<form method="post" action="https://api.bitebrake.com/api/submit">
  <input type="hidden" name="access_key" value="YOUR_FORM_KEY">
  <label for="contact-email">Email</label>
  <input id="contact-email" type="email" name="email" autocomplete="email" required>
  <label for="contact-message">Message</label>
  <textarea id="contact-message" name="message" rows="5" required></textarea>
  <input name="botcheck" type="text" hidden tabindex="-1" autocomplete="off">
  <button type="submit">Send message</button>
</form>
```

## Set only the form action {#set-only-the-form-action}

If your site builder only accepts a form action, choose Form action URL in Form setup. Copy the per-form URL into your builder’s action setting and use the POST method. The URL includes your public access key, so you can skip the hidden access\_key field. The installation examples update to use that URL.

## Send a test {#send-a-test}

Submit a sample from the published page. Open Inbox for that form, check the fields and the delivery state, and verify you can respond to the address shown. Tests that reach the inbox count toward the workspace’s monthly allowance.

## Choose the production domains {#choose-the-production-domains}

Once the form works, open Settings and add the hostnames allowed to submit. Include the published domain and any preview domains you regularly test from. Retest once the list is in place.

* [Form customization](customizations.md)
* [Troubleshooting](troubleshooting.md)

## Pause or remove a form {#pause-or-remove-a-form}

Turn off the switch beside the form name to pause new submissions. The existing inbox and settings stay available. To permanently remove a form, a workspace owner can choose Delete from the form’s action menu in the Forms library and type the current form name to confirm.
