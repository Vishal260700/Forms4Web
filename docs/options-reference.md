---
description: "See which request fields are stored and which control how a submission is handled."
---

# Options reference

## Request fields {#request-fields}

Use stable names between 1 and 100 characters. Custom fields appear in your inbox and their values can be text, numbers, booleans, or lists of these types.

| Field | What it does |
| --- | --- |
| `access_key` | The public key for /api/submit. The key in /api/submit/{key} takes precedence when using that path. |
| `apikey` | Legacy public key field. Used when the URL key and access\_key are absent. Excluded from stored fields and deliveries. |
| `email` | Stored as a form field. A valid value can set Reply-To and receive a configured autoresponder. |
| `subject` | Stored with the submission. A plain-text value can set the notification’s subject. |
| `from_name` | Stored with the submission. A plain-text value can set the notification’s sender display name when Settings leaves it blank. |
| `replyto` | Overrides the email used for Reply-To when valid. The value is not stored as a form field. |
| `ccemail` | Requests additional notification copies when a paid form enables Allow CC from website submissions. Separate addresses with semicolons. |
| `redirect` | Requests an absolute HTTPS confirmation URL for a native HTML submission when that form enables redirects. The URL must share the submitting page’s origin. |
| `botcheck` | Leave this hidden field empty. A filled honeypot triggers the spam filter. Eligible entries appear in the Spam folder. |
| `cf-turnstile-response` | Turnstile widget token. Required when the form uses Turnstile. |
| `h-captcha-response` | hCaptcha widget token. Required when the form uses hCaptcha. |
| `g-recaptcha-response` | Provider token for a form that uses reCAPTCHA v2 or v3. For v3 use the forms4web\_submit action. |
| `recaptcha_response` | Legacy reCAPTCHA v3 token for the contact action. Requires Accept older reCAPTCHA v3 embeds in Security settings and is used when g-recaptcha-response is absent. |

## Server-owned controls {#server-owned-controls}

Configure the default redirect and webhook destinations in the dashboard. Forms can opt in to same-origin submission redirects. The redirect and webhook fields are excluded from stored submission fields. Properties named \_\_proto\_\_, constructor, and prototype are also reserved.

With Allow CC from website submissions enabled in Email configuration, the form adds eligible ccemail addresses after saved recipients. Forms4Web checks workspace verification and the plan limit and ignores unavailable or malformed addresses. The field is excluded from stored submission fields and CSV exports. Retrying an accepted submission with the same idempotency key reuses the original delivery.

```html
<input type="hidden" name="ccemail" value="team@example.com; accounts@example.com">
```

## Files and repeat values {#files-and-repeat-values}

Use a multipart request for named file inputs and repeat the field name to send several values with a standard form. Use arrays for repeated values in JSON. Avoid naming different questions identically unless they intentionally have the same key.

* [API reference](api-reference.md)
* [Customization](customizations.md)
