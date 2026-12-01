---
description: "Connect a custom HTML form in Webflow, Framer, or another visual site editor."
---

# Site builders

## Insert an embed {#insert-an-embed}

Use an HTML embed where the builder supports one. Add the native form markup and keep it outside any form wrapper that the builder already created. If the builder strips scripts, choose a native HTML submission.

* [Webflow](<https://bitebrake.com/platforms/webflow-contact-form>)
* [Framer](<https://bitebrake.com/platforms/framer-contact-form>)

## Check the published page {#check-the-published-page}

Publish to the hostname where visitors will use the form. Test there because the editor and the live page can use different permissions and origins. For an iframe, run the test inside the actual iframe and check whether the builder permits form submissions.

## Test the visitor journey {#test-the-visitor-journey}

Check labels, keyboard access, error messages, and success navigation on mobile and desktop. If you use an embed sandbox, verify that the confirmation URL opens where you expect.

* [Landing page builders](landing-page-builders.md)
