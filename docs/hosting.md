---
description: "Deploy your website wherever you like and send its form to Forms4Web."
---

# Hosting providers

## Keep two independent URLs {#keep-two-independent-urls}

The website URL is where visitors see the form. Its action is the absolute Forms4Web endpoint URL. The services can use different hosts and domains. Check that both use HTTPS in production.

## Check host defaults {#check-host-defaults}

Some hosts can capture form submissions themselves. When moving a form to Forms4Web, remove any host-specific interception settings for that form and check the final rendered action after deployment.

* [Vercel](<https://bitebrake.com/platforms/vercel-contact-form>)
* [Netlify](<https://bitebrake.com/platforms/netlify-contact-form>)
* [Cloudflare](<https://bitebrake.com/platforms/cloudflare-contact-form>)

## Test preview and production {#test-preview-and-production}

Add any preview and production hostnames that you intend to use if your form restricts origins. A preview you no longer use can be removed from the allowed list without redeploying the site.
