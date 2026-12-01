---
description: "Connect forms built in React, Next.js, Vue, Nuxt, Svelte, and other client frameworks."
---

# JavaScript frameworks

## Keep the form semantics {#keep-the-form-semantics}

Wrap controls in a form, associate a label with every field, and handle the submit event instead of the button click. Native markup works for static and hydrated pages. A controlled form can add local state for pending, server error, and success.

* [React](<https://bitebrake.com/platforms/react-contact-form>)
* [Vue](<https://bitebrake.com/platforms/vue-contact-form>)
* [Svelte](<https://bitebrake.com/platforms/svelte-contact-form>)

## Choose where to send {#choose-where-to-send}

A directly submitted browser form is the simpler path for static exports. An existing framework server can validate or enrich fields before forwarding them. A server-side request has no browser origin, so review form domain settings and use a dedicated form if needed.

* [Next.js](<https://bitebrake.com/platforms/nextjs-contact-form>)
* [Nuxt](<https://bitebrake.com/platforms/nuxt-contact-form>)
* [Next.js Server Action](<https://bitebrake.com/blog/nextjs-server-actions-contact-form>)

## Keep framework data private {#keep-framework-data-private}

Use the public form key in browser code. Keep webhook credentials, CAPTCHA secrets, and any credentials for downstream tools in server-side settings.
