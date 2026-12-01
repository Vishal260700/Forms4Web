---
description: "Add a Forms4Web contact form to a WordPress page or theme."
---

# WordPress

## Add native markup {#add-native-markup}

In the block editor, use Custom HTML for the simplest version of the form. If your role or hosting setup removes form markup, ask a site administrator to add it through a supported theme or block.

* [Use the form markup](installation.md#connect-the-markup)
* [WordPress Custom HTML block](<https://wordpress.org/documentation/article/custom-html/>)

## Avoid duplicate submission handlers {#avoid-duplicate-submission-handlers}

When adding the form beside an existing plugin, make sure it is outside that plugin’s form and its action points to Forms4Web. An existing plugin can still handle other forms on the same page.

## Test after publishing {#test-after-publishing}

Check the published page, including any caching or optimization layer. Send a test and look for the submission in Forms4Web rather than your WordPress admin.
