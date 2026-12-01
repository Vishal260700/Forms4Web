---
description: "Send attachments, verify CAPTCHA tokens, add follow-up email, and route form events."
---

# Paid features

## Attachment uploads {#attachment-uploads}

Use multipart/form-data and a named file field. Pro allows two files per submission, up to 5 MB each and 5 GB per workspace. Agency allows three files, up to 10 MB each and 10 GB per workspace. Signed-in members can preview supported images, PDFs, and text files from the form inbox or File Manager, and download any available attachment.

For a multi-file picker, open your form’s Setup and copy the Drag &amp; drop example. It includes your plan’s file limits and your configured CAPTCHA. Visitors can choose files from their device, drop them, and remove individual files before sending. The example accepts PDF, PNG, and JPEG. Update the file input’s accept attribute and its hint to suit your form.

If the files would make the email too large to send, use the link in the notification to download them from the inbox.

* [File upload example](<https://bitebrake.com/examples/file-upload-form>)
* [Drag-and-drop example](<https://bitebrake.com/examples/javascript-file-upload-form>)
* [Compare plans](<https://bitebrake.com/pricing>)

## Add drag and drop to an existing form {#add-drag-and-drop-to-an-existing-form}

Add data-forms4web-upload to a named file input and load the upload script once. Keep method="post" and enctype="multipart/form-data" on the form. The file stays in the browser until the visitor submits.

Use required for a mandatory attachment, multiple for a multi-file selection, and accept to limit the file picker. Set data-forms4web-max-files and data-forms4web-max-file-bytes to client-side limits that fit your plan. The server also checks the combined uploads across all file inputs.

To customize the drop hint, add data-forms4web-drop-label. The regular file picker works without JavaScript.

```html
<label>Attachments
  <input type="file" name="attachment" data-forms4web-upload multiple accept="image/*,.pdf"
    data-forms4web-max-files="2" data-forms4web-max-file-bytes="5000000">
</label>
<script src="https://api.bitebrake.com/client/upload.js" defer></script>
```

## CAPTCHA {#captcha}

Starter, Pro, and Agency can also use Cloudflare Turnstile or Google reCAPTCHA v2 or v3. Register your published hostnames with your provider. Save its secret in form Settings and copy the matching Setup example. The site key can appear in your website’s markup.

```html
<!-- Load the script once on your page. -->
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<!-- Put this element inside your form. -->
<div class="cf-turnstile" data-sitekey="YOUR_PUBLIC_SITE_KEY"></div>
```

* [Try the reCAPTCHA v2 example](<https://bitebrake.com/examples/recaptcha-contact-form>)
* [Embed a Turnstile widget](<https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/>)
* [Display reCAPTCHA v2](<https://developers.google.com/recaptcha/docs/display>)
* [Set up reCAPTCHA v3](<https://developers.google.com/recaptcha/docs/v3>)

## Use reCAPTCHA v3 with your own code {#use-recaptcha-v3-with-your-own-code}

Request a fresh token for each submit attempt with grecaptcha.execute using the action forms4web\_submit. Send it in g-recaptcha-response immediately. Forms4Web requires that action and a verification score of at least 0.5. The installed HTML and JavaScript examples already request a fresh token.

If your existing embed sends recaptcha\_response with the contact action, select Google reCAPTCHA v3 and enable Accept older reCAPTCHA v3 embeds in Security settings. The legacy token must meet the same score and hostname checks. When both fields are present, Forms4Web verifies g-recaptcha-response.

## Autoresponders {#autoresponders}

On Pro or Agency, save a short plain-text response in Settings after enabling CAPTCHA. A valid submitted email and configured outgoing email are required. Send a test from the published form and review the response before you share the form.

Add placeholders such as {field:first\_name} to the subject or reply message. In Preview reply, open Sample fields to test the placeholders with example values. The preview uses the sample data only for rendering.

## Remove branding from notification emails {#remove-branding-from-notification-emails}

Pro and Agency workspace owners can enable email branding removal where available. Submission notifications still include a secure workspace link and use the service’s verified sending address.

## Manage subscription add-ons {#manage-subscription-add-ons}

Pro includes three teammate seats and Agency includes ten. The workspace owner has a separate seat. Workspace owners can add teammate seats, linked inboxes, attachment storage, or email branding removal when those add-ons are available. Add-ons selected at checkout show their recurring prices in Stripe.

Choose add-ons from Upgrade your plan when starting a subscription. Switch between monthly and yearly pricing, then review your selections and their quoted recurring cost before opening Stripe.

To manage an eligible existing subscription, open Billing &amp; usage and choose Add-ons. Review the updated recurring price and any estimated adjustment before confirming. If Stripe requests payment, use the invoice link and refresh the status after paying. Your existing limits stay in place until Stripe applies the change.

Use the billing portal to update payment details, or contact support if the change is unavailable.

* [Open billing](<https://app.bitebrake.com/app/billing>)

## Check your subscription {#check-your-subscription}

Workspace owners can open Billing &amp; usage to see payment status and scheduled cancellation. Choose Refresh billing after returning from Stripe to reload subscription status and invoices. The workspace plan updates when Forms4Web receives confirmation from Stripe.

Eligible Pro workspaces with add-ons can select Review Agency upgrade to keep their current billing cycle and add-ons. Check the estimated charge or credit before confirming. If Stripe requests payment, use Resume Agency upgrade to find the invoice and check the status. Contact support for other plan changes that the portal cannot make.

* [Open billing](<https://app.bitebrake.com/app/billing>)

## Workspace members and automation {#workspace-members-and-automation}

Pro and Agency workspace owners can invite teammates. Open the invitation link with the email address that received it, then select Open workspace. On Starter, Pro, and Agency, connect a webhook to deliver submissions to an endpoint you manage.

* [Webhook setup](integrations.md)
* [Open team settings](<https://app.bitebrake.com/app/account/team>)
