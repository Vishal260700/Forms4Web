---
description: "Choose fields, delivery settings, and what visitors see after submitting."
---

# Customize a form

## Fields and validation {#fields-and-validation}

Give each control a descriptive label and a stable name such as project\_type or order\_reference. Browser validation can catch empty required fields and malformed email addresses before a request. Keep any privacy notice and choice about optional fields in your own form.

## Email destination and reply address {#email-destination-and-reply-address}

In Settings, choose the verified addresses that receive submission notifications. A valid replyto field takes precedence over an email field for the Reply-To address. A subject from the form settings takes precedence over a submitted subject, followed by the form name. The sender display name from Settings takes precedence over a submitted from\_name.

Workspace owners can verify recipient addresses with Manage linked emails while creating a form or editing its email settings. The form stays open while you verify. You can also manage addresses in Account → Linked emails. A pending verification reserves a linked email slot. Your sign-in email and teammate addresses are available through workspace membership. Your plan sets a separate recipient limit for each form.

## Choose an email layout {#choose-an-email-layout}

Choose Plain text, Summary card, or Letter in the form’s email notification settings. Styled notifications include a plain-text version. You can keep your recipient routing, introductory message, and sender display name with any layout.

Pro and Agency can choose Custom HTML, use inline styles for color, typography, and spacing, and add a logo from a fixed HTTPS image URL. In the template text, use a placeholder such as {field:message} to insert a submitted value. Open Preview email to check the layout with sample data. The preview marks the logo position without loading the hosted image.

Preview email shows the current draft’s To, Cc, and Bcc recipients and the Reply-to address from the sample data. Sample fields lists up to ten merge fields used in the draft. Edit the values and select Update preview to check the result. In Advanced options, use Preview email changes to check draft introductions and see the subject reference added when email grouping is off. Previewing leaves your settings unsaved and sends no message.

Open Change template in Email configuration to browse built-in layouts and their previews. Choose Use template and save your email configuration. All plans can preview the full gallery. Pro and Agency can use the Modern, Elegant, Compact, Bold, Dark, and Custom HTML layouts.

## Choose an email introduction {#choose-an-email-introduction}

On a paid plan, open Settings → Advanced options → Email introduction to use standard text, write a custom introduction, or hide it. Choosing standard text or hiding the introduction keeps your saved custom text available for later.

## Success page {#success-page}

Set an After-submit redirect in Settings → Email configuration to send successful native form submissions to a page you own. Leave it blank to use the Forms4Web confirmation page.

For separate confirmation pages, turn on Allow a redirect from the HTML form and add a hidden redirect field to each page. Use a full HTTPS URL with the same origin as the page that submits the form. Forms4Web uses the saved fallback if the field is unavailable or the URL fails that check. Set a fixed after-submit redirect in the dashboard if your confirmation page uses a different origin.

An inline Fetch integration receives a JSON result and can choose its own navigation or message.

```html
<input type="hidden" name="redirect" value="https://example.com/support/thanks">
```

## Set a retention window {#set-a-retention-window}

New forms store submissions for three years by default. To change the period, open Settings → Advanced options → Submission storage retention. Choose 7 days, 30 days, 3 months, 1 year, 3 years, or Match plan history. Pro and Agency can keep submissions indefinitely.

Saving a new policy applies it to future submissions and opens a review for existing entries. The review counts submissions and attachments that would expire immediately. Use Review stored submissions to return to this step later. Cleanup permanently deletes expired submissions and their attachments. Open any visible entry to see its storage deadline or how long it remains visible in Spam.

The plan’s history window determines how far back you can view and export stored entries. When a workspace with indefinite retention moves to a plan that lacks that option, new entries are stored for the plan’s history period until you change the setting or upgrade.

## Add hCaptcha on any plan {#add-hcaptcha-on-any-plan}

Open the form’s Settings and choose Managed hCaptcha when available. Save the setting and copy the updated code from Form setup to add the challenge to your site.

To use your own keys, create a site key for your website in hCaptcha. Choose hCaptcha in form settings and save the public site key and secret. The generated example embeds the public site key. Forms4Web verifies the challenge before storing the submission.

* [hCaptcha setup](<https://docs.hcaptcha.com/>)

## Pause and replace a key {#pause-and-replace-a-key}

Pause the form in Settings to stop new submissions while keeping the existing records. When you replace its key, update every deployed copy because the previous key stops accepting submissions immediately.

* [All form options](options-reference.md)
