import { proUploadLimits } from "../product/browser-upload-example.js";
import { installationExamples } from "../product/form-installation.js";

const origin = "https://forms.yourdomain.com";
const endpoint = `${origin}/api/submit`;
const accessKey = "YOUR_FORM_ACCESS_KEY";

const providerDocs = {
  slack: "https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/",
  discord: "https://docs.discord.com/developers/resources/webhook",
  telegram: "https://core.telegram.org/bots/api#sendmessage",
  sheets: "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append",
  next: "https://nextjs.org/docs/app/guides/forms",
  reactHookForm: "https://react-hook-form.com/docs/useform/setvalue",
  netlify: "https://docs.netlify.com/manage/forms/setup/",
};

const text = (title, text) => ({ title, text });
const code = (title, text, code, language = "html") => ({ title, text, code, language });
const item = (slug, title, summary, category, sections, extra = {}) => ({
  slug, title, summary, category, sections, ...extra,
});

const contactFields = `  <label>Name <input name="name" autocomplete="name" required></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Message <textarea name="message" rows="5" maxlength="4000" required></textarea></label>`;

function form(fields = contactFields, { id, multipart = false, button = "Send message", status = false } = {}) {
  return `<form${id ? ` id="${id}"` : ""} action="${endpoint}" method="post"${multipart ? ' enctype="multipart/form-data"' : ""}>
  <input type="hidden" name="access_key" value="${accessKey}">
${fields}
  <div hidden><label>Leave empty <input name="botcheck" tabindex="-1" autocomplete="off"></label></div>
  <button type="submit">${button}</button>
${status ? '  <p role="status"></p>\n' : ""}</form>`;
}

const asyncScript = `<script type="module">
  const form = document.querySelector("#contact");
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    status.textContent = "Sending…";

    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new FormData(form),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.error || "The form could not be sent.");
      }
      form.reset();
      status.textContent = "Message received.";
    } catch (error) {
      status.textContent = error.message || "Please try again.";
    } finally {
      button.disabled = false;
    }
  });
</script>`;

const relayPayload = `{
  "id": "submission_123",
  "fields": {
    "email": "visitor@example.com",
    "message": "I'd like to discuss a project."
  }
}`;

const recipientSetup = "Replace the example origin and access key with the values from your form’s setup screen. Send a test message from each site you publish and check the submission in your inbox.";

const recaptchaV2Form = `<script src="https://www.google.com/recaptcha/api.js" async defer></script>
${form(`${contactFields}
  <div class="g-recaptcha" data-sitekey="YOUR_RECAPTCHA_SITE_KEY"></div>`)}`;

export const articles = [
  item("webhooks-connect-any-app", "Route form submissions with webhooks", "Build a small delivery pipeline between your form and the tools that act on each response.", "Automation", [
    text("Choose when to push", "A webhook lets a receiving service respond as soon as a submission arrives. A workflow in n8n, Make, or Zapier can filter requests, notify a team, or create a task. A backend you control is a good fit for application logic that needs tests or version control."),
    code("Design a stable payload", "Pick the fields the other system needs and give each event a stable identifier. This is an illustrative event shape for your workflow, so map your actual source fields before testing.", relayPayload, "json"),
    text("Handle repeat deliveries", "Record the event ID before doing work that could have side effects. Acknowledge delivery quickly, process longer jobs in a queue, and track failed deliveries so they can be replayed. If the sender signs requests, verify the signature against the raw body."),
  ]),
  item("telegram-notifications-form-submissions", "Send form alerts to Telegram", "Turn new submissions into short bot messages for a private chat or team group.", "Integrations", [
    text("Set up the chat", "Create a bot through BotFather, start a chat with it or invite it to your group, then obtain the destination chat ID from a bot update. Keep the bot token in a server environment variable or an automation platform’s credential store."),
    code("Call sendMessage from your workflow", "After accepting and validating a submission, make a server-side request with a short notification and the configured chat ID.", `const endpoint = "https://api.telegram.org/bot" + process.env.TELEGRAM_TOKEN + "/sendMessage";
const response = await fetch(endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    chat_id: process.env.TELEGRAM_CHAT_ID,
    text: "A new contact request is waiting in Forms4Web.",
  }),
});
if (!response.ok) throw new Error("Telegram delivery failed");`, "javascript"),
    text("Check access", "Use a private group if alerts include personal information. Test with a harmless submission, inspect non-success API responses, and follow the retry interval in a rate-limit reply."),
  ], { sources: [providerDocs.telegram] }),
  item("discord-webhook-form-submissions", "Post new form requests to Discord", "Give a private Discord channel a readable alert when a new response needs attention.", "Integrations", [
    text("Choose the destination", "Create an incoming webhook for a channel visible to your response team. Keep its URL in a server-side secret and send only the fields channel members need."),
    code("Make the outbound request", "Run this in an automation or server. Suppress mentions so content from visitors cannot ping members.", `await fetch(process.env.DISCORD_WEBHOOK_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    content: "New website request. Open Forms4Web to review it.",
    allowed_mentions: { parse: [] },
  }),
});`, "javascript"),
    text("Verify delivery", "Submit a test response and verify the destination channel. Handle Discord rate limits with a queue and follow the retry time it provides."),
  ], { sources: [providerDocs.discord] }),
  item("slack-notifications-form-submissions", "Notify a Slack channel about new submissions", "Bring lead and support notifications to the team without forwarding each message by hand.", "Integrations", [
    text("Set up an incoming webhook", "Enable incoming webhooks for an app in your Slack workspace and authorize a destination channel. Slack issues a URL for the channel. Store it in the automation or backend that makes the request."),
    code("Start with a short alert", "Send a text payload from a workflow and include only metadata that belongs in the channel.", `const response = await fetch(process.env.SLACK_WEBHOOK_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text: "New website message in Forms4Web." }),
});
if (!response.ok) throw new Error("Slack delivery failed");`, "javascript"),
    text("Test changes outside the live channel", "Use a test channel while developing your formatting. If you add visitor input to Slack formatting blocks, use plain-text fields where possible."),
  ], { sources: [providerDocs.slack] }),
  item("send-form-submissions-google-sheets", "Turn form responses into a Google Sheets log", "Make a shared tracker with stable columns and one row per response.", "Integrations", [
    text("Create the response log", "On a paid workspace, open a form’s Integrations tab, choose Connect Google Sheets, and approve the connection in Google. Forms4Web creates the response log in your Drive. Use a separate tab for assignment, analysis, and comments so the managed Submissions tab can keep collecting rows."),
    code("Append a row from a workflow", "Use an automation connector or the Sheets API under a server-side credential with edit access. For visitor text, use RAW value input to keep strings from being interpreted as formulas.", `const appendBody = {
  values: [[receivedAt, submissionId, fields.name, fields.email]],
};

// POST to spreadsheets.values.append for your target range.
// Include valueInputOption=RAW and the appendBody JSON.`, "javascript"),
    text("Control access to rows", "Review sharing before sending real submissions. Map only relevant fields, submit test data with an empty optional value, and check that its columns remain aligned."),
  ], { sources: [providerDocs.sheets] }),
  item("tailwindcss-form-validation", "Style validation feedback with Tailwind CSS", "Use native constraints and a small set of styles to make incomplete form fields easy to find.", "Frontend", [
    text("Start with constraints in the markup", "Use a proper input type, an explicit label, and required only for fields the recipient needs. Browser constraints improve input feedback. The server still decides which submitted values to accept."),
    code("Expose an error after interaction", "This field marks up the label and hint independently. The user-invalid variant highlights invalid fields after a submit attempt or when the browser determines the visitor has interacted with the field.", `<label class="block" for="email">Email address</label>
<input id="email" name="email" type="email" required autocomplete="email"
  aria-describedby="email-hint"
  class="block w-full rounded-lg border p-3 user-invalid:border-red-600">
<p id="email-hint" class="mt-1 text-sm text-slate-600">
  We’ll use this address to reply.
</p>`),
    text("Keep feedback readable", "If an async request fails, show a status message beside the submit button, keep the entered values, and allow another attempt. Check what happens with a keyboard and a screen reader."),
  ], { sources: ["https://tailwindcss.com/docs/hover-focus-and-other-states"] }),
  item("contact-forms-portfolio-websites", "Add a project inquiry form to your portfolio", "Ask for the information you need to respond to prospective clients from the first message.", "Use cases", [
    text("Keep the first message easy to send", "Name, email, and a short description are a good starting point. Add a timeline or budget range only if it changes how you respond. A short explanation of when visitors can expect a reply helps set expectations."),
    code("Start with a project field", recipientSetup, form(`${contactFields}\n  <label>Ideal start date <input name="start_date" type="date"></label>`, { button: "Send inquiry" })),
    text("Test the published page", "Use a phone and a keyboard to complete the form. Check that the reply address is set as expected and that you can find the message from the form’s inbox."),
  ]),
  item("nextjs-server-actions-contact-form", "Send a Next.js form through a Server Action", "Validate a form on your Next.js server and forward its fields to Forms4Web.", "Frameworks", [
    text("Choose a server-capable deployment", "A Server Action is useful when you already have a Next.js server, need private validation, or want to enrich the submission. A static export can submit directly from the browser."),
    code("Define the action and form", "Put this Server Component in app/contact/page.tsx. Set FORMS4WEB_ENDPOINT and FORMS4WEB_ACCESS_KEY in the deployment environment. For a restricted form, set FORMS4WEB_SITE_ORIGIN to the public origin of your Next.js site. This example assumes CAPTCHA is disabled.", `import { redirect } from "next/navigation";

async function sendContact(values: FormData) {
  "use server";

  const endpoint = process.env.FORMS4WEB_ENDPOINT;
  const key = process.env.FORMS4WEB_ACCESS_KEY;
  if (!endpoint || !key) throw new Error("Missing form configuration");

  const email = values.get("email");
  const message = values.get("message");
  if (typeof email !== "string" || !email.includes("@") ||
      typeof message !== "string" || !message.trim() || message.length > 4000) {
    redirect("/contact?sent=0");
  }

  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json" });
  const siteOrigin = process.env.FORMS4WEB_SITE_ORIGIN;
  if (siteOrigin) headers.set("Origin", siteOrigin);

  let accepted = false;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ access_key: key, email, message }),
    });
    accepted = response.ok && (await response.json()).success === true;
  } catch {
    accepted = false;
  }
  redirect(accepted ? "/contact?sent=1" : "/contact?sent=0");
}

export default function Contact() {
  return <form action={sendContact}>
    <label>Email <input name="email" type="email" required /></label>
    <label>Message <textarea name="message" maxLength={4000} required /></label>
    <button>Send message</button>
  </form>;
}`, "tsx"),
    text("Render outcome on the contact page", "Use the sent query parameter or an action state to show whether the message was accepted. Verify the deployment allows outbound HTTPS to your Forms4Web endpoint."),
  ], { sources: [providerDocs.next] }),
  item("working-contact-forms-jamstack-websites-api", "Connect a Jamstack form to an HTTP endpoint", "Keep your pages static and give your contact form a destination that accepts POST requests.", "Architecture", [
    text("Separate page hosting from form delivery", "A static build can serve HTML through a CDN while a form endpoint handles incoming requests. The button can submit a normal browser POST or a Fetch request with inline feedback."),
    code("Deploy a native form first", recipientSetup, form()),
    text("Verify real origins", "Test both your staging and production sites. If you use the allowed-domain setting, review the hostname your site uses in each environment. A Content Security Policy can also restrict destinations through form-action or connect-src."),
  ]),
  item("react-hook-form-watch-setvalue-modify-fields", "Update dependent inputs with React Hook Form", "Keep an optional field in sync with a visitor’s choice while preserving a predictable submission payload.", "Frameworks", [
    text("Watch one field at a time", "Register both controls, read the field that drives the dependency with useWatch, and call setValue when the dependent field should be reset. Start mismatched fields with explicit defaults."),
    code("Clear a value when its field becomes irrelevant", "Use this in a client component. The phone field is meaningful only when the visitor asks for a call.", `import { useEffect } from "react";
import { useForm, useWatch } from "react-hook-form";

export default function ContactPreferences({ onSubmit }) {
  const { control, handleSubmit, register, setValue } = useForm({
    defaultValues: { email: "", replyBy: "email", phone: "" },
  });
  const replyBy = useWatch({ control, name: "replyBy" });

  useEffect(() => {
    if (replyBy !== "phone") {
      setValue("phone", "", { shouldValidate: true });
    }
  }, [replyBy, setValue]);

  return <form onSubmit={handleSubmit(onSubmit)}>
    <label>Email <input type="email" {...register("email", { required: true })} /></label>
    <label>Reply by
      <select {...register("replyBy")}>
        <option value="email">Email</option>
        <option value="phone">Phone call</option>
      </select>
    </label>
    {replyBy === "phone" && <label>Phone
      <input type="tel" {...register("phone", { required: true })} />
    </label>}
    <button>Send message</button>
  </form>;
}`, "jsx"),
    text("Test changing the choice", "Complete the phone field, switch to email, and inspect the values passed to your submit handler. Validate the conditional rules where you process requests as well."),
  ], { sources: [providerDocs.reactHookForm] }),
  item("working-contact-forms-netlify-hosting", "Connect a Netlify-hosted site to Forms4Web", "Deploy your pages to Netlify and send submissions to your independent form endpoint.", "Hosting", [
    text("Pick one handler for each form", "Remove the migrated form’s netlify or data-netlify attributes. If JavaScript renders it, remove its matching hidden HTML definition and any form-name included in the request. Set the action to Forms4Web or change the POST URL in your submit handler, then redeploy. Other forms can keep their existing handler."),
    code("Put the endpoint in your page", recipientSetup, form()),
    text("Test a deploy preview and production", "Open the published page and submit a message from each hostname. If you configured an allowlist or a site Content Security Policy, check that both permit your chosen destinations."),
  ], { sources: [providerDocs.netlify] }),
  item("working-contact-forms-static-websites", "Make a static HTML contact page that can receive messages", "Send messages from a plain HTML page and see submissions in your inbox.", "Getting started", [
    text("Create your form key", "Sign in to Forms4Web, create a form for the contact page, and copy its public access key. Use one key per form when you want their inboxes and settings to stay independent."),
    code("Paste a working form", recipientSetup, form()),
    text("Publish and revisit", "Use HTTPS in production, verify that messages land in the right inbox, and submit once with an invalid email to check the browser’s feedback. Set a success page in the dashboard if you want visitors to stay on your site."),
  ]),
];

const reactForm = `export default function Contact() {
  return (
    <form action="${endpoint}" method="post">
      <input type="hidden" name="access_key" value="${accessKey}" />
      <label>Email <input name="email" type="email" required /></label>
      <label>Message <textarea name="message" required /></label>
      <button type="submit">Send message</button>
    </form>
  );
}`;

const scriptForm = form(contactFields, { id: "contact", status: true }) + "\n\n" + asyncScript;

const platformRows = [
  ["nextjs", "Next.js", "Frameworks", "Choose a native JSX form for a static export. If you already deploy a Next.js server, you can also forward requests from a Server Action.", "Use the native form in a Server Component or a static export. Add a Client Component boundary if you use React state or an onSubmit handler. A Server Action requires a server runtime.", reactForm, "jsx", providerDocs.next],
  ["react", "React", "Frameworks", "Submit a contact form from a React component using a native browser POST.", "Put this component in the route or dialog where visitors contact you. If you add an onSubmit handler, prevent default only when you are sending the request yourself.", reactForm, "jsx", "https://react.dev/reference/react-dom/components/form"],
  ["vue", "Vue", "Frameworks", "Use a Vue template with native controls or bind the request lifecycle with Vue state.", "Place the form inside a component template. Use @submit.prevent only if your handler sends the request and renders the outcome itself.", `<template>
${form()}
</template>`, "vue", "https://vuejs.org/guide/essentials/event-handling.html#event-modifiers"],
  ["astro", "Astro", "Frameworks", "Publish a working form from a static Astro component without hydrating the page.", "Put the markup in an .astro component or page after its frontmatter. The browser posts directly to the Forms4Web URL. Add a client script if you need inline request feedback.", form(), "astro", "https://docs.astro.build/en/basics/astro-components/#the-component-template"],
  ["html", "HTML", "Web basics", "Add a contact form to a plain web page with built-in browser validation.", "Place the markup between your page’s body tags. After a successful native POST, the browser opens the Forms4Web confirmation page or the thank-you URL you set for the form.", form(), "html", "https://html.spec.whatwg.org/multipage/forms.html"],
  ["javascript", "JavaScript", "Web basics", "Send a form through Fetch and update the page while visitors keep their place.", "Start with native form markup as a fallback. Add a script that locks the button while sending and announces progress in a live status element.", scriptForm, "html", "https://fetch.spec.whatwg.org/"],
  ["tailwindcss", "Tailwind CSS", "Styling", "Style your own controls with utilities and use Forms4Web for delivery.", "Add your preferred focus, border, and input styles. Preserve name attributes, accessible labels, and the form action as you restyle the markup.", form(contactFields.replace('<input name="email"', '<input class="rounded border p-2 focus-visible:outline focus-visible:outline-2" name="email"')), "html", "https://tailwindcss.com/docs/hover-focus-and-other-states#focus-visible"],
  ["bootstrap", "Bootstrap", "Styling", "Use Bootstrap’s control styles with a standard HTML form.", "Add form-label and form-control classes where they fit your stylesheet. Bootstrap’s styles do not change the URL or the field names sent by a form.", form(contactFields.replaceAll('<label>', '<label class="form-label">').replaceAll("<input ", '<input class="form-control" ').replace("<textarea ", '<textarea class="form-control" ')).replace('<button type="submit">', '<button class="btn btn-primary" type="submit">'), "html", "https://getbootstrap.com/docs/5.3/forms/overview/"],
  ["alpinejs", "Alpine.js", "Frameworks", "Add light client-side interaction while keeping standard form delivery.", "Load Alpine on the page to enable the show and hide button. The form uses a native browser POST and stays visible if JavaScript is disabled.", `<section x-data="{ open: false }">
  <button type="button" @click="open = !open" :aria-expanded="open">Contact us</button>
  <div x-show="open">
${form().split("\n").map((line) => "    " + line).join("\n")}
  </div>
</section>`, "html", "https://alpinejs.dev/essentials/installation"],
  ["svelte", "Svelte", "Frameworks", "Post a native form from a Svelte component to Forms4Web.", "Put the native form in a Svelte component and use it on a static or server-rendered page. SvelteKit’s use:enhance targets its own server actions. Use a fetch handler if you want inline feedback for the external endpoint.", form(), "svelte", "https://svelte.dev/docs/svelte/basic-markup"],
  ["gatsby", "Gatsby", "Static sites", "Deliver forms from Gatsby pages built as static HTML.", "Create src/pages/contact.jsx with the form component. Verify the action in the generated page and test the published form with JavaScript disabled and enabled.", `import * as React from "react";\n\n${reactForm}`, "jsx", "https://www.gatsbyjs.com/docs/conceptual/react-hydration/"],
  ["vite", "Vite", "Build tools", "Build a form in a Vite frontend and deploy the output to your usual host.", "Put the form in your root index.html or a component. Vite exposes VITE_-prefixed variables to browser code by default. Use the public form key in client code.", form(), "html", "https://vite.dev/guide/env-and-mode.html#env-variables"],
  ["nuxt", "Nuxt", "Frameworks", "Use a native form in a Nuxt page with fully static or server-rendered output.", "Add the standard form to a page component. A Nitro proxy requires a server deployment. Keep any server-only settings in private runtime config.", `<template>
${form()}
</template>`, "vue", "https://nuxt.com/docs"],
  ["framer", "Framer", "Site builders", "Use a Framer Code Component for a native form that renders on the published page.", "In Assets, open Code and create a code file. Add the React component below, place it on the page, and publish. Test the form and confirmation on the published site.", `import * as React from "react";\n\n${reactForm}`, "jsx", "https://www.framer.com/developers/components-introduction"],
  ["hugo", "Hugo", "Static sites", "Reuse your contact form across Hugo pages with a template partial.", "Save the markup in layouts/_partials/contact-form.html. Render it in the page template with {{ partial \"contact-form.html\" . }}. Hugo’s default Markdown configuration omits raw HTML, so use an HTML template or shortcode.", form(), "html", "https://gohugo.io/templates/types/#partial"],
  ["webflow", "Webflow", "Site builders", "Use a Code Embed on Webflow and keep submission handling independent of hosting.", "Add a Code Embed outside any Webflow Form Block. The embed requires an eligible paid Workspace or Site plan. Publish and test on the webflow.io staging domain or your custom domain.", form(), "html", "https://help.webflow.com/hc/en-us/articles/33961332238611-Custom-code-embed"],
  ["jekyll", "Jekyll", "Static sites", "Add a contact form to a generated Jekyll page or reusable include.", "Save the markup in _includes/contact-form.html. Put {% include contact-form.html %} in your contact page or its layout. Check the rendered form under _site if you use Jekyll’s default output directory.", form(), "html", "https://jekyllrb.com/docs/step-by-step/05-includes/"],
  ["eleventy", "Eleventy", "Static sites", "Render normal form markup from an Eleventy layout or template.", "Place the HTML in your contact page’s .html, .njk, or .liquid template. A shared layout adds it to every page that uses that layout. Check the form in the generated output.", form(), "html", "https://www.11ty.dev/docs/layouts/"],
  ["vercel", "Vercel", "Hosting", "Deploy your website to Vercel and let Forms4Web receive submissions.", "Set the form action to the full Forms4Web submission URL. If you use Allowed websites, add the exact hostnames where visitors open it. A Vercel Git branch URL gives you a stable hostname for preview testing.", form(), "html", "https://vercel.com/docs/deployments/generated-urls#generated-from-git"],
  ["netlify", "Netlify", "Hosting", "Send form posts from a Netlify deploy to a destination that stays with your project.", "If this form previously used Netlify Forms, remove its detection markers, hidden matching definition, and form-name field wherever they appear. Update the HTML action or JavaScript POST, redeploy, and test on a preview before replacing the production form.", form(), "html", providerDocs.netlify],
  ["cloudflare", "Cloudflare Pages", "Hosting", "Serve the page on Cloudflare Pages and submit to Forms4Web over HTTPS.", "If your site uses a Content Security Policy, allow the Forms4Web origin in form-action for a native form or connect-src for Fetch. If you use Allowed websites, add the production hostname and the exact Pages preview hostname you test. A branch alias stays stable across preview deploys.", form(), "html", "https://developers.cloudflare.com/pages/configuration/preview-deployments/#preview-aliases"],
];

const platformArticles = {
  nextjs: '/blog/nextjs-server-actions-contact-form',
  netlify: '/blog/working-contact-forms-netlify-hosting',
  tailwindcss: '/blog/tailwindcss-form-validation',
};

export const platforms = platformRows.map(([slug, name, category, summary, setup, snippet, language, source]) =>
  item(`${slug}-contact-form`, name, summary, category, [
    text("Add it to the page", setup),
    code("Connect your form", recipientSetup, snippet, language),
    text("Test the deployment", "Submit a test message from the deployed page, check your form inbox, and verify the recipient can reply."),
  ], { sources: [source], icon: slug, details: { article: platformArticles[slug] } }),
);

export const integrations = [
  item("google-sheets", "Google Sheets", "Copy each new form response to a spreadsheet in your Google Drive.", "Direct integration", [
    text("Connect the form", "Open Integrations on a paid form and set up Google Sheets. Sign in with Google and approve access. Create a spreadsheet, or use Google Picker to choose an editable file and select or create a tab. Existing tabs can be blank or have unique plain-text headings without gaps or extra spaces in row 1 and all data under those headings."),
    text("Review the copied rows", "Submit a test response and open the connected spreadsheet. New connections put the submission ID and received time alongside submitted fields. A field uses an existing heading when the names match exactly, or gets a new column on the right. Attachment files remain available in the Forms4Web inbox."),
    text("Manage sharing and delivery", "Control access through Google Drive. Keep the managed Submissions tab in its original order and use separate tabs to sort or report on responses. Disconnect or reconnect from the form settings. Previously copied rows remain in your spreadsheet."),
  ], { sources: ["https://developers.google.com/workspace/sheets/api/scopes"], icon: "sheets", details: { article: "/blog/send-form-submissions-google-sheets" } }),
  item("slack", "Slack", "Send form notifications to the Slack channel where your team works.", "Direct integration", [
    text("Connect your channel", "Create an incoming webhook in Slack for a channel your response team monitors. On a paid form, open Integrations, choose Slack, and save the webhook URL. Treat the URL as a credential."),
    text("Review a test message", "Submit a sample response and check the channel. Messages show the form name and submitted fields. Long responses include a note to open the full entry in the Forms4Web inbox."),
  ], { sources: [providerDocs.slack], icon: "slack", details: { article: "/blog/slack-notifications-form-submissions" } }),
  item("discord", "Discord", "Notify your moderators or project team through a private Discord channel.", "Automation guide", [
    text("Create a channel webhook", "Choose a channel and copy its webhook URL into the automation that sends messages. Keep the URL out of public form code."),
    text("Review notification previews", "New responses arrive as structured Discord embeds with channel mentions disabled. Long responses show a preview and are available in full in the Forms4Web inbox. Test with a sample response before forwarding live data."),
  ], { sources: [providerDocs.discord], icon: "discord", details: { article: "/blog/discord-webhook-form-submissions" } }),
  item("telegram", "Telegram", "Send a short form alert to a Telegram chat using a bot.", "Automation guide", [
    text("Connect the Forms4Web bot", "Open the Telegram card in your form’s Integrations tab. If the Forms4Web bot is available, open its private chat or group link. Start the bot, return to the dashboard, and confirm the verified chat. To move future submissions to a different chat, choose Change chat and verify the new destination."),
    text("Use your own bot", "Set up a Telegram bot and start a conversation or add it to a group. Enter its sendMessage endpoint and the chat ID in the Telegram card. Send a test submission to confirm the destination."),
  ], { sources: [providerDocs.telegram], icon: "telegram", details: { article: "/blog/telegram-notifications-form-submissions" } }),
  item("webhooks", "Webhooks", "Send form events to an automation or a service you operate.", "Developer integration", [
    text("Choose a receiver", "Use an HTTPS endpoint for your webhook trigger. Put the shared secret, if used by the sender, in your own workflow or deployment settings."),
    text("Validate and route events", "Test the incoming event shape, validate sender information where available, and use the event identifier to prevent duplicate work after retries."),
  ], { icon: "webhooks", details: { article: "/blog/webhooks-connect-any-app" } }),
  item("notion", "Notion", "Send new submissions to a Notion database from your form’s Integrations tab.", "Form integration", [
    text("Prepare a Notion connection", "Create an internal connection with Read content and Insert content capabilities. Add it as a connection on the original database. Open Manage data sources in the database’s settings and copy the data source ID."),
    text("Connect and test", "In Forms4Web, open the paid form’s Integrations tab and choose Notion. Enter the internal connection token and data source ID. Use Send test to create a sample page and check that it appears in the database."),
    text("Find your submissions", "Each new response creates a page. Form fields, the timestamp, and the submission ID appear in the page body. Open the Forms4Web inbox for the full response and any attached files."),
  ], { sources: ["https://developers.notion.com/guides/connections-and-tokens/internal-connections", "https://developers.notion.com/reference/retrieve-a-data-source"], icon: "notion" }),
  item("airtable", "Airtable", "Plan a workflow that creates structured Airtable records from form responses.", "Automation guide", [
    text("Define the target table", "Set up the required Airtable fields and choose whether values should remain as submitted or follow internal categories."),
    text("Connect a workflow", "Give your own automation connection only the base access it needs. Create a sample record and verify that optional fields are handled as planned."),
  ], { sources: ["https://airtable.com/developers/web/api/introduction"], icon: "airtable" }),
];

const wizardScript = `<script type="module">
  const form = document.querySelector("#survey");
  const steps = [...form.querySelectorAll("fieldset")];
  let current = 0;

  function showStep(index, focus = true) {
    current = index;
    steps.forEach((step, position) => { step.hidden = position !== current; });
    steps[1].disabled = current === 0;
    if (focus) steps[current].querySelector("input, textarea, select, button")?.focus();
  }

  form.querySelectorAll("[data-step]").forEach((button) => { button.hidden = false; });
  showStep(0, false);

  form.addEventListener("click", (event) => {
    const next = event.target.closest("[data-step]");
    if (!next) return;
    const direction = Number(next.dataset.step);
    if (direction > 0) {
      const invalid = steps[current].querySelector(":invalid");
      if (invalid && !invalid.reportValidity()) return;
    }
    showStep(current + direction);
  });

  form.addEventListener("keydown", (event) => {
    if (current !== 0 || event.key !== "Enter" || !event.target.matches("input")) return;
    event.preventDefault();
    steps[0].querySelector('[data-step="1"]').click();
  });
</script>`;

function wizard(questionFields, followUp, button) {
  return form(`  <fieldset>
    <legend>Step 1 of 2</legend>
${questionFields}
    <button type="button" data-step="1" hidden>Continue</button>
  </fieldset>
  <fieldset>
    <legend>Step 2 of 2</legend>
${followUp}
    <button type="button" data-step="-1" hidden>Back</button>
  </fieldset>`, { id: "survey", button }).replace(
    `  </fieldset>\n  <div hidden>`,
    `    <button type="submit">${button}</button>\n  </fieldset>\n  <div hidden>`,
  ).replace(`\n  <button type="submit">${button}</button>`, "") + "\n\n" + wizardScript;
}

function feedbackPopover() {
  return `<button type="button" popovertarget="feedback">Share feedback</button>
<div popover id="feedback" role="region" aria-labelledby="feedback-title">
  <h2 id="feedback-title">Share feedback</h2>
  <button type="button" popovertarget="feedback" popovertargetaction="hide">Close</button>
${form('  <label>Feedback <textarea name="message" rows="4" required></textarea></label>\n  <label>Reply email <input name="email" type="email"></label>', { button: "Send feedback" })}
</div>`;
}

function dialogForm(title, fields = contactFields) {
  return `<button type="button" id="open-contact">${title}</button>
<dialog aria-labelledby="contact-heading" id="contact-dialog">
  <h2 id="contact-heading">${title}</h2>
  <button id="close-contact" type="button">Close</button>
${form(fields)}
</dialog>

<script type="module">
  const dialog = document.querySelector("#contact-dialog");
  document.querySelector("#open-contact").addEventListener("click", () => dialog.showModal());
  document.querySelector("#close-contact").addEventListener("click", () => dialog.close());
</script>`;
}

const attachmentFields = `${contactFields}
  <label>Supporting file <input name="attachment" type="file" accept=".pdf,.png,.jpg,.jpeg"></label>`;

const maskedPhone = form(`${contactFields}
  <label>US or Canadian phone number
    <input id="contact-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" aria-describedby="phone-hint">
  </label>
  <p id="phone-hint">A ten-digit number, with area code.</p>`) + "\n\n" + String.raw`<script type="module">
  const phone = document.querySelector("#contact-phone");
  phone.addEventListener("blur", () => {
    const digits = phone.value.replace(/\D/g, "");
    const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    if (local.length !== 10) return;
    phone.value = local.slice(0, 3) + "-" + local.slice(3, 6) + "-" + local.slice(6);
  });
</script>`;

const templateRows = [
  ["basic-html-contact-form", "A simple contact form", "A compact inquiry form with a name, an email, and a message.", "HTML", "Paste the markup into your page and style each control with your existing classes. The browser visits a confirmation page after a successful post.", form()],
  ["ajax-contact-form", "Contact form with inline feedback", "An asynchronous submission keeps visitors on the contact page while showing its progress.", "JavaScript", "Paste the form and script together. The submit button stays disabled only while the request is in flight, and a failed request preserves the fields.", scriptForm],
  ["multi-step-nps-form", "Two-step recommendation score", "Collect a recommendation score and an optional explanation in a short survey.", "JavaScript", "The first step validates scores from zero through ten. A back button lets respondents update the score without losing their comment.", wizard(
    '    <label>How likely are you to recommend us? <input name="score" type="number" min="0" max="10" required></label>',
    '    <label>What influenced your score? <textarea name="reason" rows="4"></textarea></label>',
    "Send feedback",
  )],
  ["multistep-survey-form", "Two-step discovery survey", "Ask about a project first, then collect an email for the follow-up.", "JavaScript", "Change the project choices to match your services. The final POST includes all named fields from both steps.", wizard(
    '    <label>What are you building? <select name="project" required><option value="">Choose one</option><option>Website</option><option>App</option><option>Something else</option></select></label>',
    '    <label>Work email <input name="email" type="email" autocomplete="email" required></label>',
    "Send inquiry",
  )],
  ["javascript-form-validation", "Contact form with constraint validation", "Combine required fields and browser validation with an inline submission result.", "JavaScript", "Add constraints that reflect the kind of responses you need. The message in this example accepts between ten and four thousand characters.", form(contactFields.replace('rows="5" maxlength="4000"', 'rows="5" minlength="10" maxlength="4000"'), { id: "contact", status: true }) + "\n\n" + asyncScript],
  ["contact-form-popup-widget", "Contact dialog", "Keep the form available behind a Contact button on a busy page.", "HTML and JavaScript", "The native dialog makes the page behind it inactive while open. Verify Escape, the close button, and focus return from a keyboard.", dialogForm("Contact us")],
  ["popover-feedback-widget", "Small feedback panel", "Collect a short note from anywhere on your site without leaving a form visible all the time.", "HTML", "Place the feedback button where keyboard users can find it. The Popover API opens the panel without blocking the rest of the page. Email is optional.", feedbackPopover()],
  ["file-upload-form", "Contact form with a supporting file", "Collect a document or picture alongside a message when attachments are configured.", "HTML", "Use this on an endpoint configured to accept attachments. The accept attribute filters the file picker, and your receiving service must still enforce size and type limits.", form(attachmentFields, { multipart: true })],
  ["javascript-file-upload-form", "Contact form with drag-and-drop attachments", "Let visitors browse for files, drop them, and review their selection before sending.", "JavaScript", "This example uses the Pro limits. On Agency, copy the Drag & drop example from your form’s Setup to include your plan’s limits and your CAPTCHA configuration.", installationExamples({ accessKey }, true, origin, proUploadLimits).upload],
  ["multi-column-contact-form", "Contact form with a responsive grid", "Fit short fields across two columns when there is room and stack them on mobile.", "HTML and CSS", "The named fields behave like any other HTML form. Change the breakpoint to match the container where you place the form.", `<style>
  .contact-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
  .contact-grid label { display: grid; gap: .25rem; }
  .contact-grid label:has(textarea) { grid-column: 1 / -1; }
  @media (max-width: 32rem) { .contact-grid { grid-template-columns: 1fr; } }
</style>

${form().replace("<form ", '<form class="contact-grid" ')}`],
  ["masked-phone-input-form", "Contact form with phone formatting", "Format US and Canadian phone numbers after typing, without interrupting the cursor.", "HTML and JavaScript", "This sample formats ten-digit national numbers when the field loses focus. For international audiences, remove the formatter and accept country codes so users can enter their local format.", maskedPhone],
  ["dark-mode-contact-form", "Contact form that follows the system theme", "Let the form adapt to a visitor’s system appearance.", "HTML and CSS", "Setting color-scheme lets native controls match the chosen theme. Verify focus rings and error states in both modes after applying your site’s colors.", `<style>
  .theme-contact { color-scheme: light dark; color: light-dark(#22232b, #f4f4f7); background: light-dark(#f4f4f7, #22232b); padding: 1rem; }
  .theme-contact label { display: grid; gap: .25rem; margin-bottom: .75rem; }
</style>

${form().replace("<form ", '<form class="theme-contact" ')}`],
  ["raw-contact-form", "Unstyled email and message form", "The fewest moving parts needed to accept a simple message.", "HTML", "Use this markup to check your endpoint before adding styles and scripts. Every visible input that you want to receive needs a stable name.", form('  <label>Email <input name="email" type="email" required></label>\n  <label>Message <textarea name="message" required></textarea></label>')],
];

export const templates = templateRows.map(([slug, title, summary, category, instructions, snippet]) =>
  item(slug, title, summary, category, [
    text("Use this template", instructions),
    code("Copy the code", recipientSetup, snippet),
  ]),
);

export const examples = [
  ...templateRows.map(([slug, title, summary, category, instructions, snippet]) =>
    item(slug, title, summary, category, [
      code("Try the example", instructions, snippet),
      text("Connect your own form", recipientSetup),
    ], { details: { template: `/templates/${slug}` } }),
  ),
  item("recaptcha-contact-form", "Contact form with a CAPTCHA check", "Add a Google reCAPTCHA v2 checkbox to a contact form on your website.", "Spam controls", [
    text("Configure reCAPTCHA v2", "On Starter, Pro, or Agency, register the hostnames where your form runs for the reCAPTCHA v2 checkbox. In your Forms4Web form’s Settings, select Google reCAPTCHA v2 and save the verification secret there. The Free plan supports hCaptcha."),
    code("Copy the contact form", "Replace the Forms4Web origin and form access key with the values from Setup. Replace YOUR_RECAPTCHA_SITE_KEY with Google’s public site key. The widget adds the g-recaptcha-response field when a visitor completes the challenge.", recaptchaV2Form),
    text("Test the published form", "Submit a test after completing the challenge and confirm it reached your inbox. Then test submitting with no challenge response. Forms4Web verifies the response before accepting the submission. Complete a fresh challenge before retrying if Google reports an expired or previously used response."),
  ], {
    details: { preview: {
      code: form(`${contactFields}
  <label><input type="checkbox" required> Simulate completing the CAPTCHA</label>`),
      notice: "Simulated CAPTCHA. Submissions stay in this preview.",
    } },
    sources: ["https://developers.google.com/recaptcha/docs/display", "https://developers.google.com/recaptcha/docs/verify"],
  }),
];

const comparisonRows = [
  ["formspree", "Formspree", "https://formspree.io/", "Formspree offers form endpoints with tools for connecting forms to workflows.", "To switch an existing form, replace its HTML action or JavaScript submit destination with the Forms4Web endpoint and include the new form’s public key. Review conditional workflows and spam settings before moving production traffic."],
  ["formspark", "Formspark", "https://formspark.io/", "Formspark focuses on delivering submissions from forms you build.", "If your volume varies by season, compare the current billing model and any submission caps alongside the inbox features you need."],
  ["typeform", "Typeform", "https://help.typeform.com/hc/en-us/articles/360029252892-Share-your-form", "Typeform provides a hosted form-building experience suited to guided surveys.", "Replace a Typeform contact embed with fields on your site and connect their submit handler to Forms4Web. For a guided survey, recreate and test any answer-based branching before switching."],
  ["jotform", "Jotform", "https://www.jotform.com/help/67-which-form-embed-code-should-i-use/", "Jotform offers a visual form builder with hosted links and several embedding options.", "When replacing an embed, recreate the fields and any required widgets in your site’s HTML. Update any pages that still point to the hosted Jotform link."],
  ["basin", "Basin", "https://docs.usebasin.com/creating-forms/overview/", "Basin offers a form backend and a builder for form workflows.", "Replace the endpoint and add your Forms4Web key for an HTML form. For a Basin Form Studio embed, recreate the form fields and interaction first. Re-test your thank-you page and any dynamic values used in redirects."],
  ["getform", "Forminit (formerly Getform)", "https://forminit.com/docs/form-blocks/", "Forminit offers a headless API and an SDK with named sender and field blocks.", "Replace the current action or SDK request with the Forms4Web endpoint and key. Map Forminit’s fi-sender-email field to email for reply routing and fi-text-message to message, then confirm delivery and replies."],
  ["formkeep", "FormKeep", "https://support.formkeep.com/docs/feature-setup/", "FormKeep provides a submission endpoint for existing HTML as well as a visual builder with hosted links and embeds.", "For a FormKeep-hosted form, export the HTML from Form Designer and host it on your site. Point its action at Forms4Web, add the public access key, and test the field rules and reply behavior."],
  ["formcarry", "Formcarry", "https://formcarry.com/form/html-contact-form", "Formcarry provides a per-form endpoint for HTML posts and JavaScript requests.", "Update the form action or fetch destination and include the Forms4Web access_key field. In a fetch handler, keep the HTTP status check and use result.success instead of Formcarry’s result.code check."],
  ["netlify-forms", "Netlify Forms", providerDocs.netlify, "Netlify Forms detects configured forms from eligible Netlify deploys.", "If your form belongs to a Netlify project, compare using its platform feature with an endpoint you can keep when changing hosts."],
  ["kwesforms", "KwesForms", "https://kwesforms.com/docs/v2/form-setup", "KwesForms v2 accepts HTML posts and offers an optional script for validation and specialized fields.", "Keep your named fields, change the form action, and include the hidden access_key. If you used the KwesForms script, replace its rules and specialized controls. Retain any server-side checks your workflow requires."],
  ["slapform", "Slapform", "https://slapform.com/docs/name-triggers", "Slapform accepts HTML and JavaScript submissions and recognizes slap_subject and slap_replyto for notifications.", "Rename slap_subject to subject and slap_replyto to replyto. Use email if the field should also appear in the inbox. A subject configured in Forms4Web takes precedence. Verify a test notification before switching."],
  ["formbackend", "FormBackend", "https://www.formbackend.com/documentation/special-fields", "FormBackend receives submissions from forms on sites you already operate.", "If your form uses FormBackend’s _reply_to field, rename it to replyto. Send a test submission and check where the notification’s reply goes."],
  ["formbucket", "FormBucket", "https://www.formbucket.com/", "FormBucket documents a unique HTML POST URL per bucket and CSV or JSON export for stored submissions.", "Export the entries you need before replacing the form action. Add the Forms4Web key and test your thank-you page. If your script expects FormBucket’s JSON id or error, update it to use the Forms4Web response fields."],
  ["formsubmit", "FormSubmit", "https://formsubmit.co/documentation", "FormSubmit uses recipient-based endpoints for HTML and AJAX, and activates delivery by email.", "Move FormSubmit’s _next thank-you URL into the Forms4Web form’s redirect setting for native HTML. Change the action or AJAX URL and include the new public key. Verify the recipient and send a test before switching."],
];

const comparisonTypes = {
  typeform: ['Hosted form builder', 'Create and publish the form in Typeform, then share the link or embed it on a page.'],
  jotform: ['Hosted form builder', 'Create the form in Jotform’s editor. Its JavaScript embed updates with editor changes. A copied source-code embed needs to be replaced after changes.'],
  'netlify-forms': ['Hosting platform feature', 'With form detection enabled, Netlify scans the published HTML. A form rendered by JavaScript needs matching field names in a static HTML definition and a matching form-name in the POST.'],
  basin: ['Submission endpoint and visual builder', 'Use a custom form endpoint or create a form with Basin’s builder.'],
  formkeep: ['Submission endpoint and visual builder', 'Connect an existing HTML form or publish a form built in Form Designer.'],
};

const extraComparisonSources = {
  basin: ['https://docs.usebasin.com/creating-forms/form-studio/'],
  formspark: ['https://documentation.formspark.io/troubleshooting/limits-and-plans.html'],
  formkeep: ['https://support.formkeep.com/docs/feature-form-designer/'],
  formbucket: ['https://www.formbucket.com/guides/json-endpoints'],
  getform: ['https://forminit.com/getform/'],
  kwesforms: ['https://kwesforms.com/docs/v2/form-validation-rules'],
  formsubmit: ['https://formsubmit.co/ajax-documentation', 'https://formsubmit.co/help'],
  typeform: ['https://help.typeform.com/hc/en-us/articles/360029116392-What-is-branching-logic'],
};

export const alternatives = comparisonRows.map(([slug, provider, source, overview, decision]) =>
  item(slug, `Forms4Web and ${provider}`, decision, "Comparison", [
    ...(slug === 'formspark' ? [text('Compare how allowances reset', 'Formspark gives its initial workspace a one-time allowance of 250 submissions and sells non-expiring packs of 50,000 submissions per workspace. Forms4Web allowances reset each UTC calendar month. If a form is seasonal, use your busiest month to choose a Forms4Web plan.')] : []),
    text("Test on your own page", "Set up a staging form with the same input names and success behavior you need in production. Send sample submissions to each provider and check delivery, inbox access, and any required export before switching."),
  ], { sources: [source, ...(extraComparisonSources[slug] || [])], details: {
    provider,
    comparison: comparisonTypes[slug] || ['Submission endpoint', overview],
    freeQuota: slug === 'formspree' ? { amount: 50, url: 'https://help.formspree.io/articles/account-management/account-limits/' } : null,
  } }),
);

export const tools = [
  item("email-obfuscator", "Email obfuscator", "Encode a public email address to make it less obvious to simple scrapers.", "Browser utility", [
    text("Choose compatible markup", "Encoded HTML can display the address without leaving it in plain text in the source. Test any rendering method on the page where it will be placed."),
    text("Protect the address itself", "A browser must eventually display or decode the address for visitors. Use a contact form if your inbox address needs to stay out of the public page."),
  ], { icon: "lock" }),
  item("mailto-link-generator", "Mailto link generator", "Build an email link with an optional subject, message, and copy recipients.", "Browser utility", [
    text("Generate link markup", "Add one or more recipients, then fill the fields you want people to see when their mail app opens. Copy the link or the HTML anchor into your page."),
    text("Check your email client", "A mailto link opens a visitor’s configured mail app and leaves sending up to them. Test the body, subject, and recipient fields in the apps your audience is likely to use."),
  ], { icon: "mail", sources: ["https://www.rfc-editor.org/rfc/rfc6068"] }),
];
